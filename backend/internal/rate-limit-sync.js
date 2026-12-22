import {
	buildRateLimitConfigs,
	parseGlobalSettingRow,
	RATE_LIMIT_DIR,
	restoreRateLimitSnapshot,
	writeRateLimitFiles,
} from "../lib/rate-limit.js";
import { global as logger } from "../logger.js";
import deadHostModel from "../models/dead_host.js";
import proxyHostModel from "../models/proxy_host.js";
import redirectionHostModel from "../models/redirection_host.js";
import settingModel from "../models/setting.js";

/**
 * Loads the global rate-limit setting and all non-deleted HTTP hosts from the
 * database, regenerates /data/nginx/rate_limit/*.conf, and optionally tests and
 * reloads Nginx.
 */
const rateLimitSync = {
	/**
	 * Reads current rate-limit state from the DB and builds nginx config content.
	 *
	 * @returns {Promise<{ globalConfig: Object, generated: { httpConfig: String, hostConfigs: Map<String, String> } }>}
	 */
	buildFromDb: async (includeHost = null) => {
		const [settingRow, proxyHosts, redirectionHosts, deadHosts] = await Promise.all([
			settingModel.query().where("id", "rate-limit").first(),
			proxyHostModel.query().where("is_deleted", 0),
			redirectionHostModel.query().where("is_deleted", 0),
			deadHostModel.query().where("is_deleted", 0),
		]);

		const globalConfig = parseGlobalSettingRow(settingRow);
		const hosts = [
			...proxyHosts.map((h) => ({ ...h, hostType: "proxy_host" })),
			...redirectionHosts.map((h) => ({ ...h, hostType: "redirection_host" })),
			...deadHosts.map((h) => ({ ...h, hostType: "dead_host" })),
		].filter(
			(h) =>
				h.meta?.nginx_online !== false ||
				(includeHost && h.hostType === includeHost.hostType && h.id === includeHost.id),
		);

		const generated = buildRateLimitConfigs({ globalConfig, hosts });
		return { globalConfig, generated };
	},

	/**
	 * Writes /data/nginx/rate_limit/*.conf from the database without reloading nginx.
	 * Returns `{ changed, snapshot }` so callers can test/reload or roll back on error.
	 *
	 * @param   {String} [dir]
	 * @param   {Object} [includeHost]
	 * @returns {Promise<{ changed: Boolean, snapshot: Map<String, String> }>}
	 */
	writeConfigs: async (dir = RATE_LIMIT_DIR, includeHost = null) => {
		const { generated } = await rateLimitSync.buildFromDb(includeHost);
		return writeRateLimitFiles(dir, generated);
	},

	/**
	 * Rewrites rate-limit configs from the database, runs `nginx -t`, and reloads
	 * nginx when anything changed. If `nginx -t` fails, rolls back to the previous
	 * on-disk files and rethrows.
	 *
	 * @param   {Object}  [options]
	 * @param   {Boolean} [options.forceReload=false]
	 * @returns {Promise<{ changed: Boolean, reloaded: Boolean }>}
	 */
	syncAndReload: async ({ forceReload = false } = {}) => {
		const internalNginx = (await import("./nginx.js")).default;
		const { changed, snapshot } = await rateLimitSync.writeConfigs();

		if (!changed && !forceReload) {
			return { changed: false, reloaded: false };
		}

		try {
			await internalNginx.reload();
			logger.info("Rate limit nginx configuration synced and reloaded");
			return { changed, reloaded: true };
		} catch (err) {
			logger.error(`Nginx reload failed after rate limit update, rolling back: ${err.message}`);
			restoreRateLimitSnapshot(RATE_LIMIT_DIR, snapshot);
			throw err;
		}
	},
};

export default rateLimitSync;
