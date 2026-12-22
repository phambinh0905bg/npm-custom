import express from "express";
import internalNginxConfig from "../../internal/nginx-config.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import validator from "../../lib/validator/index.js";
import { debug, express as logger } from "../../logger.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

const parseBooleanQuery = (val) => val === "true" || val === "1" || val === true;

/**
 * GET /api/nginx/configs/domains
 */
router
	.route("/domains")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())
	.get(async (req, res, next) => {
		try {
			const data = await internalNginxConfig.listDomains(res.locals.access);
			res.status(200).send(data);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

/**
 * GET /api/nginx/configs/domain?domain=...&expand_includes=true|false
 */
router
	.route("/domain")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())
	.get(async (req, res, next) => {
		try {
			const data = await validator(
				{
					required: ["domain"],
					additionalProperties: false,
					properties: {
						domain: {
							type: "string",
							minLength: 1,
							maxLength: 253,
						},
						expand_includes: {
							type: "boolean",
						},
					},
				},
				{
					domain: typeof req.query.domain === "string" ? req.query.domain : "",
					expand_includes: parseBooleanQuery(req.query.expand_includes),
				},
			);

			const result = await internalNginxConfig.getByDomain(res.locals.access, data);
			res.status(200).send(result);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

/**
 * GET /api/nginx/configs/host/:host_type/:host_id?expand_includes=true|false
 */
router
	.route("/host/:host_type/:host_id")
	.options((_, res) => {
		res.sendStatus(204);
	})
	.all(jwtdecode())
	.get(async (req, res, next) => {
		try {
			const data = await validator(
				{
					required: ["host_type", "host_id"],
					additionalProperties: false,
					properties: {
						host_type: {
							type: "string",
							enum: ["proxy", "redirection", "dead"],
						},
						host_id: {
							type: "integer",
							minimum: 1,
						},
						expand_includes: {
							type: "boolean",
						},
					},
				},
				{
					host_type: req.params.host_type,
					host_id: Number.parseInt(req.params.host_id, 10),
					expand_includes: parseBooleanQuery(req.query.expand_includes),
				},
			);

			const result = await internalNginxConfig.getByHost(res.locals.access, data);
			res.status(200).send(result);
		} catch (err) {
			debug(logger, `${req.method.toUpperCase()} ${req.path}: ${err}`);
			next(err);
		}
	});

export default router;
