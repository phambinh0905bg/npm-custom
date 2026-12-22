import fs from "node:fs";
import errs from "../lib/error.js";
import { DEFAULT_GLOBAL_RATE_LIMIT, validateAndNormalizeGlobalSetting } from "../lib/rate-limit.js";
import settingModel from "../models/setting.js";
import internalNginx from "./nginx.js";
import rateLimitSync from "./rate-limit-sync.js";

const DEFAULT_RATE_LIMIT_ROW = {
	id: "rate-limit",
	name: "Rate Limit",
	description: "Global server-wide Nginx rate limiting",
	value: "disabled",
	meta: DEFAULT_GLOBAL_RATE_LIMIT,
};

const internalSetting = {
	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @param  {String}  data.id
	 * @return {Promise}
	 */
	update: (access, data) => {
		let previousRow = null;
		let patchData = data;

		return access
			.can("settings:update", data.id)
			.then((/*access_data*/) => {
				return internalSetting.get(access, { id: data.id });
			})
			.then((row) => {
				if (row.id !== data.id) {
					// Sanity check that something crazy hasn't happened
					throw new errs.InternalValidationError(
						`Setting could not be updated, IDs do not match: ${row.id} !== ${data.id}`,
					);
				}

				previousRow = row;

				if (row.id === "rate-limit") {
					const normalized = validateAndNormalizeGlobalSetting(
						typeof data.value !== "undefined" ? data.value : row.value,
						typeof data.meta !== "undefined" ? data.meta : row.meta,
					);
					patchData = {
						id: row.id,
						value: normalized.value,
						meta: normalized.meta,
					};
				}

				return settingModel.query().where({ id: data.id }).patch(patchData);
			})
			.then(() => {
				return internalSetting.get(access, {
					id: data.id,
				});
			})
			.then((row) => {
				if (row.id === "default-site") {
					// write the html if we need to
					if (row.value === "html") {
						fs.writeFileSync("/data/nginx/default_www/index.html", row.meta.html, { encoding: "utf8" });
					}

					// Configure nginx
					return internalNginx
						.deleteConfig("default")
						.then(() => {
							return internalNginx.generateConfig("default", row);
						})
						.then(() => {
							return internalNginx.test();
						})
						.then(() => {
							return internalNginx.reload();
						})
						.then(() => {
							return row;
						})
						.catch((/*err*/) => {
							internalNginx
								.deleteConfig("default")
								.then(() => {
									return internalNginx.test();
								})
								.then(() => {
									return internalNginx.reload();
								})
								.then(() => {
									// I'm being slack here I know..
									throw new errs.ValidationError("Could not reconfigure Nginx. Please check logs.");
								});
						});
				}

				if (row.id === "rate-limit") {
					return rateLimitSync
						.syncAndReload()
						.then(() => row)
						.catch(async (err) => {
							// Revert database row if nginx rejected the generated config
							if (previousRow) {
								await settingModel.query().where({ id: row.id }).patch({
									value: previousRow.value,
									meta: previousRow.meta,
								});
							}
							throw new errs.ValidationError(
								`Could not apply rate limit configuration to Nginx: ${err.message}`,
							);
						});
				}

				return row;
			});
	},

	/**
	 * @param  {Access}   access
	 * @param  {Object}   data
	 * @param  {String}   data.id
	 * @return {Promise}
	 */
	get: (access, data) => {
		return access
			.can("settings:get", data.id)
			.then(() => {
				return settingModel.query().where("id", data.id).first();
			})
			.then(async (row) => {
				if (row) {
					return row;
				}
				if (data.id === "rate-limit") {
					await settingModel.query().insert(DEFAULT_RATE_LIMIT_ROW);
					return settingModel.query().where("id", data.id).first();
				}
				throw new errs.ItemNotFoundError(data.id);
			});
	},

	/**
	 * This will only count the settings
	 *
	 * @param   {Access}  access
	 * @returns {*}
	 */
	getCount: (access) => {
		return access
			.can("settings:list")
			.then(() => {
				return settingModel.query().count("id as count").first();
			})
			.then((row) => {
				return Number.parseInt(row.count, 10);
			});
	},

	/**
	 * All settings
	 *
	 * @param   {Access}  access
	 * @returns {Promise}
	 */
	getAll: (access) => {
		return access.can("settings:list").then(() => {
			return settingModel.query().orderBy("description", "ASC");
		});
	},
};

export default internalSetting;
