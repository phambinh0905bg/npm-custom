import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { isPlainDomainName } from "./domain-log-map.js";
import errs from "./error.js";

/**
 * Global and per-domain Nginx rate limiting (limit_req + limit_conn).
 *
 * Design:
 * - /data/nginx/rate_limit/http.conf is included from the http block in
 *   nginx.conf, before host server blocks. It defines shared memory zones,
 *   whitelist geo/map blocks, and the server-wide (global) rate limit.
 * - /data/nginx/rate_limit/host_<prefix>_<id>.conf is optionally included inside
 *   each host's server block. It is only written when that host has at least one
 *   domain with a custom per-domain rule.
 * - Every zone key is gated through `map $host` (with `hostnames;` for wildcard
 *   domains) and `geo` (for IP/CIDR whitelists). An empty key ("") causes nginx
 *   to skip counting for that zone, which lets per-domain custom/off rules cleanly
 *   override the global limit even when multiple domains share one server block.
 */

export const RATE_LIMIT_DIR = "/data/nginx/rate_limit";

export const RATE_LIMIT_HOST_TYPES = {
	proxy_host: "proxy",
	redirection_host: "redirect",
	dead_host: "dead",
};

const ZONE_PREFIX_BY_HOST_TYPE = {
	proxy_host: "p",
	redirection_host: "r",
	dead_host: "d",
};

export const VALID_MODES = ["inherit", "custom", "off"];
export const VALID_RATE_UNITS = ["r/s", "r/m"];
export const VALID_DELAY_MODES = ["nodelay", "delay", "strict"];
export const VALID_STATUS_CODES = [429, 503, 403, 444];
export const VALID_LOG_LEVELS = ["info", "notice", "warn", "error"];

export const DEFAULT_GLOBAL_RATE_LIMIT = {
	rate: 30,
	rate_unit: "r/s",
	burst: 20,
	delay_mode: "nodelay",
	delay: 10,
	limit_conn: 0,
	status_code: 429,
	log_level: "warn",
	zone_size_mb: 10,
	whitelist: [],
};

export const DEFAULT_DOMAIN_RATE_LIMIT = {
	mode: "inherit",
	rate: 30,
	rate_unit: "r/s",
	burst: 20,
	delay_mode: "nodelay",
	delay: 10,
	limit_conn: 0,
	status_code: 429,
	log_level: "warn",
	zone_size_mb: 2,
	whitelist: [],
};

/**
 * Checks whether a value is a valid IPv4/IPv6 address or CIDR prefix suitable
 * for an nginx `geo` block. Never accepts whitespace, hostnames, or nginx syntax.
 *
 * @param   {String} value
 * @returns {Boolean}
 */
export const isValidWhitelistEntry = (value) => {
	if (typeof value !== "string") {
		return false;
	}
	const trimmed = value.trim();
	if (!trimmed || /[\s;{}'"#\\]/.test(trimmed)) {
		return false;
	}
	const parts = trimmed.split("/");
	if (parts.length > 2) {
		return false;
	}
	const ip = parts[0];
	const version = net.isIP(ip);
	if (version === 0) {
		return false;
	}
	if (parts.length === 2) {
		if (!/^\d+$/.test(parts[1])) {
			return false;
		}
		const prefix = Number.parseInt(parts[1], 10);
		const maxPrefix = version === 4 ? 32 : 128;
		if (prefix < 0 || prefix > maxPrefix) {
			return false;
		}
	}
	return true;
};

const toInt = (value, fallback, field, min, max) => {
	if (typeof value === "undefined" || value === null || value === "") {
		return fallback;
	}
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isInteger(num) || num < min || num > max) {
		throw new errs.ValidationError(`${field} must be an integer between ${min} and ${max}`);
	}
	return num;
};

const normalizeWhitelist = (input) => {
	if (typeof input === "undefined" || input === null) {
		return [];
	}
	if (!Array.isArray(input)) {
		throw new errs.ValidationError("whitelist must be an array of IP or CIDR strings");
	}
	const result = [];
	const seen = new Set();
	for (const raw of input) {
		if (typeof raw !== "string") {
			throw new errs.ValidationError("whitelist entries must be strings");
		}
		const entry = raw.trim();
		if (!entry) {
			continue;
		}
		if (!isValidWhitelistEntry(entry)) {
			throw new errs.ValidationError(`Invalid IP or CIDR in rate limit whitelist: ${entry}`);
		}
		if (!seen.has(entry)) {
			seen.add(entry);
			result.push(entry);
		}
	}
	if (result.length > 200) {
		throw new errs.ValidationError("whitelist cannot contain more than 200 entries");
	}
	return result;
};

/**
 * Validates and normalizes a single rate-limit rule (either global meta or a custom domain rule).
 *
 * @param   {Object}  raw
 * @param   {Object}  options
 * @param   {Boolean} options.isGlobal
 * @param   {Boolean} options.enforceActive  when true, requires rate > 0 or limit_conn > 0
 * @returns {Object}
 */
export const validateAndNormalizeRule = (raw, { isGlobal = false, enforceActive = false } = {}) => {
	const defaults = isGlobal ? DEFAULT_GLOBAL_RATE_LIMIT : DEFAULT_DOMAIN_RATE_LIMIT;
	const src = raw && typeof raw === "object" ? raw : {};

	const rate = toInt(src.rate, defaults.rate, "rate", 0, 100000);
	const rate_unit = typeof src.rate_unit === "string" ? src.rate_unit : defaults.rate_unit;
	if (!VALID_RATE_UNITS.includes(rate_unit)) {
		throw new errs.ValidationError(`rate_unit must be one of: ${VALID_RATE_UNITS.join(", ")}`);
	}

	const burst = toInt(src.burst, defaults.burst, "burst", 0, 100000);
	const delay_mode = typeof src.delay_mode === "string" ? src.delay_mode : defaults.delay_mode;
	if (!VALID_DELAY_MODES.includes(delay_mode)) {
		throw new errs.ValidationError(`delay_mode must be one of: ${VALID_DELAY_MODES.join(", ")}`);
	}

	let delay = toInt(src.delay, defaults.delay, "delay", 0, 100000);
	const limit_conn = toInt(src.limit_conn, defaults.limit_conn, "limit_conn", 0, 100000);
	const status_code = toInt(src.status_code, defaults.status_code, "status_code", 400, 599);
	if (!VALID_STATUS_CODES.includes(status_code)) {
		throw new errs.ValidationError(`status_code must be one of: ${VALID_STATUS_CODES.join(", ")}`);
	}

	const log_level = typeof src.log_level === "string" ? src.log_level : defaults.log_level;
	if (!VALID_LOG_LEVELS.includes(log_level)) {
		throw new errs.ValidationError(`log_level must be one of: ${VALID_LOG_LEVELS.join(", ")}`);
	}

	const zone_size_mb = toInt(src.zone_size_mb, defaults.zone_size_mb, "zone_size_mb", 1, 100);
	const whitelist = normalizeWhitelist(src.whitelist);

	if (enforceActive) {
		if (rate <= 0 && limit_conn <= 0) {
			throw new errs.ValidationError("Either request rate or connection limit must be greater than 0");
		}
		if (rate > 0 && delay_mode === "delay") {
			if (burst <= 1) {
				throw new errs.ValidationError("burst must be greater than 1 when delay_mode is 'delay'");
			}
			if (delay < 1 || delay >= burst) {
				throw new errs.ValidationError(`delay must be between 1 and ${burst - 1}`);
			}
		}
	} else if (delay_mode === "delay" && burst > 1 && delay >= burst) {
		delay = Math.max(1, burst - 1);
	}

	return {
		rate,
		rate_unit,
		burst,
		delay_mode,
		delay,
		limit_conn,
		status_code,
		log_level,
		zone_size_mb,
		whitelist,
	};
};

/**
 * Validates and normalizes the global `rate-limit` setting row payload.
 *
 * @param   {String} value  "enabled" | "disabled"
 * @param   {Object} meta
 * @returns {{ value: String, meta: Object }}
 */
export const validateAndNormalizeGlobalSetting = (value, meta) => {
	if (value !== "enabled" && value !== "disabled") {
		throw new errs.ValidationError("Rate limit setting value must be 'enabled' or 'disabled'");
	}
	const normalizedMeta = validateAndNormalizeRule(meta, {
		isGlobal: true,
		enforceActive: value === "enabled",
	});
	return {
		value,
		meta: normalizedMeta,
	};
};

/**
 * Converts a setting DB row (or null/undefined) into a normalized global config object.
 *
 * @param   {Object|null|undefined} settingRow
 * @returns {Object}
 */
export const parseGlobalSettingRow = (settingRow) => {
	const enabled = settingRow?.value === "enabled";
	try {
		const meta = validateAndNormalizeRule(settingRow?.meta, { isGlobal: true, enforceActive: false });
		return { enabled, ...meta };
	} catch {
		return { enabled: false, ...DEFAULT_GLOBAL_RATE_LIMIT };
	}
};

/**
 * Validates and normalizes `host.meta.rate_limit` against the host's domain_names.
 * Entries with mode "inherit" are omitted so host metadata stays minimal.
 *
 * @param   {Object|undefined} rateLimit
 * @param   {String[]}         domainNames
 * @returns {{ domains: Array }}
 */
export const validateAndNormalizeHostRateLimit = (rateLimit, domainNames = []) => {
	if (!rateLimit || typeof rateLimit !== "object") {
		return { domains: [] };
	}
	if (typeof rateLimit.domains === "undefined") {
		return { domains: [] };
	}
	if (!Array.isArray(rateLimit.domains)) {
		throw new errs.ValidationError("meta.rate_limit.domains must be an array");
	}

	const allowedDomains = new Set((domainNames || []).map((d) => String(d).toLowerCase()));
	const normalized = [];
	const seen = new Set();

	for (const entry of rateLimit.domains) {
		if (!entry || typeof entry !== "object") {
			throw new errs.ValidationError("Each rate limit domain entry must be an object");
		}
		const domain = typeof entry.domain === "string" ? entry.domain.trim().toLowerCase() : "";
		if (!domain || !allowedDomains.has(domain)) {
			// Domain may have been removed from the host in the same edit; skip silently
			continue;
		}
		if (seen.has(domain)) {
			continue;
		}
		seen.add(domain);

		const mode = typeof entry.mode === "string" ? entry.mode : "inherit";
		if (!VALID_MODES.includes(mode)) {
			throw new errs.ValidationError(`Invalid rate limit mode for ${domain}: ${mode}`);
		}
		if (mode === "inherit") {
			continue;
		}
		if (mode === "off") {
			normalized.push({ domain, mode: "off" });
			continue;
		}

		// mode === "custom"
		const rule = validateAndNormalizeRule(entry, { isGlobal: false, enforceActive: true });
		normalized.push({
			domain,
			mode: "custom",
			...rule,
		});
	}

	return { domains: normalized };
};

/**
 * Safely reads normalized domain rate-limit entries from a stored host row.
 * Never throws on legacy or malformed metadata; invalid entries are skipped.
 *
 * @param   {Object} host
 * @returns {Map<String, Object>} lowercase domain -> normalized rule
 */
export const getHostDomainRulesMap = (host) => {
	const result = new Map();
	const rawDomains = host?.meta?.rate_limit?.domains;
	if (!Array.isArray(rawDomains)) {
		return result;
	}
	const allowed = new Set((host.domain_names || []).map((d) => String(d).toLowerCase()));
	for (const entry of rawDomains) {
		if (!entry || typeof entry !== "object") continue;
		const domain = typeof entry.domain === "string" ? entry.domain.trim().toLowerCase() : "";
		if (!domain || !allowed.has(domain) || !isPlainDomainName(domain)) continue;
		if (entry.mode === "off") {
			result.set(domain, { domain, mode: "off" });
		} else if (entry.mode === "custom") {
			try {
				const rule = validateAndNormalizeRule(entry, { isGlobal: false, enforceActive: true });
				result.set(domain, { domain, mode: "custom", ...rule });
			} catch {
				// Skip malformed stored entry rather than breaking nginx
			}
		}
	}
	return result;
};

/**
 * Formats a single `limit_req` directive for nginx.
 *
 * @param   {String} zoneName
 * @param   {Object} rule
 * @returns {String|null}
 */
export const buildLimitReqDirective = (zoneName, rule) => {
	if (!rule || rule.rate <= 0) {
		return null;
	}
	const parts = [`limit_req zone=${zoneName}`];
	if (rule.burst > 0) {
		parts.push(`burst=${rule.burst}`);
		if (rule.delay_mode === "nodelay") {
			parts.push("nodelay");
		} else if (rule.delay_mode === "delay" && rule.delay >= 1 && rule.delay < rule.burst) {
			parts.push(`delay=${rule.delay}`);
		}
	}
	return `${parts.join(" ")};`;
};

/**
 * @param   {String} hostType  proxy_host | redirection_host | dead_host
 * @param   {Number} hostId
 * @returns {String}
 */
export const hostRateLimitFileName = (hostType, hostId) => {
	const prefix = RATE_LIMIT_HOST_TYPES[hostType];
	if (!prefix) {
		throw new Error(`No rate limit config for host type ${hostType}`);
	}
	return `host_${prefix}_${hostId}.conf`;
};

/**
 * Builds the full set of nginx rate-limit configuration files:
 * - `httpConfig`: /data/nginx/rate_limit/http.conf
 * - `hostConfigs`: Map<filename, content> for /data/nginx/rate_limit/host_<prefix>_<id>.conf
 *
 * Pure function with no filesystem I/O so it can be unit-tested directly.
 *
 * @param   {Object} params
 * @param   {Object} params.globalConfig  normalized global config ({ enabled, rate, ... })
 * @param   {Array}  params.hosts         array of { hostType, id, enabled, domain_names, meta }
 * @returns {{ httpConfig: String, hostConfigs: Map<String, String> }}
 */
export const buildRateLimitConfigs = ({ globalConfig, hosts = [] }) => {
	const global = {
		...DEFAULT_GLOBAL_RATE_LIMIT,
		...(globalConfig || {}),
		enabled: Boolean(globalConfig?.enabled),
	};
	const globalHasReq = global.enabled && global.rate > 0;
	const globalHasConn = global.enabled && global.limit_conn > 0;
	const globalActive = globalHasReq || globalHasConn;

	const bypassGlobalDomains = new Set();
	const inheritDomains = new Set();
	const customEntries = [];
	const hostCustomMap = new Map(); // filename -> { hasInheritDomain, entries: [] }

	for (const host of hosts) {
		if (!host?.enabled || !RATE_LIMIT_HOST_TYPES[host.hostType]) {
			continue;
		}
		const domainNames = Array.isArray(host.domain_names) ? host.domain_names : [];
		const rulesByDomain = getHostDomainRulesMap(host);
		const fileName = hostRateLimitFileName(host.hostType, host.id);
		const zonePrefix = ZONE_PREFIX_BY_HOST_TYPE[host.hostType];

		let hasInheritDomain = false;
		const entriesForHost = [];
		let customIdx = 0;

		for (const rawDomain of domainNames) {
			if (!isPlainDomainName(rawDomain)) {
				continue;
			}
			const domain = rawDomain.toLowerCase();
			const rule = rulesByDomain.get(domain);

			if (!rule) {
				hasInheritDomain = true;
				inheritDomains.add(domain);
				continue;
			}

			if (rule.mode === "off") {
				bypassGlobalDomains.add(domain);
				continue;
			}

			if (rule.mode === "custom") {
				bypassGlobalDomains.add(domain);
				const zoneKey = `${zonePrefix}_${host.id}_${customIdx++}`;
				const entry = {
					hostType: host.hostType,
					hostId: host.id,
					domain,
					zoneKey,
					rule,
				};
				customEntries.push(entry);
				entriesForHost.push(entry);
			}
		}

		if (entriesForHost.length > 0) {
			hostCustomMap.set(fileName, {
				hostType: host.hostType,
				hostId: host.id,
				hasInheritDomain,
				entries: entriesForHost,
			});
		}
	}

	const hostConfigs = new Map();

	// If neither global nor any domain custom rule is active, emit minimal empty http.conf.
	if (!globalActive && customEntries.length === 0) {
		return {
			httpConfig:
				"# Generated by Nginx Proxy Manager - do not edit, this file is rewritten.\n" +
				"# Global and per-domain rate limiting is currently disabled.\n",
			hostConfigs,
		};
	}

	const httpLines = [
		"# Generated by Nginx Proxy Manager - do not edit, this file is rewritten.",
		"# Global and per-domain rate limit zones, whitelists and maps.",
		"",
		"# Never rate-limit NPM's own Admin UI server block (prevents admin lockout)",
		"map $server_name $npm_rl_is_admin {",
		"  default 0;",
		'  "nginxproxymanager" 1;',
		'  "nginxproxymanager-dev" 1;',
		"}",
		"",
		"# Global IP/CIDR whitelist (exempt addresses resolve to an empty limit key)",
		"geo $npm_rl_global_exempt {",
		"  default 0;",
	];

	for (const cidr of global.whitelist || []) {
		if (isValidWhitelistEntry(cidr)) {
			httpLines.push(`  ${cidr} 1;`);
		}
	}
	httpLines.push(
		"}",
		"",
		'map "$npm_rl_is_admin:$npm_rl_global_exempt" $npm_rl_global_client {',
		'  "0:0" $binary_remote_addr;',
		'  default "";',
		"}",
		"",
	);

	// Global server-wide rate limit
	if (globalActive) {
		const hasWildcardBypass = [...bypassGlobalDomains].some((d) => d.startsWith("*."));
		httpLines.push(
			"# Global server-wide rate limit key (custom/off domains evaluate to empty key)",
			"map $host $npm_rl_global_key {",
			"  hostnames;",
			"  default $npm_rl_global_client;",
		);

		// If a wildcard domain is bypassed, keep explicit inherit domains active so
		// an exact domain (e.g. api.example.com) is not swallowed by *.example.com.
		if (hasWildcardBypass) {
			for (const domain of [...inheritDomains].sort()) {
				if (!domain.startsWith("*.") && !bypassGlobalDomains.has(domain)) {
					httpLines.push(`  "${domain}" $npm_rl_global_client;`);
				}
			}
		}

		for (const domain of [...bypassGlobalDomains].sort()) {
			httpLines.push(`  "${domain}" "";`);
		}
		httpLines.push("}", "");

		if (globalHasReq) {
			httpLines.push(
				`limit_req_zone $npm_rl_global_key zone=npm_rl_global:${global.zone_size_mb}m rate=${global.rate}${global.rate_unit};`,
				`limit_req_status ${global.status_code};`,
				`limit_req_log_level ${global.log_level};`,
				buildLimitReqDirective("npm_rl_global", global),
			);
		}
		if (globalHasConn) {
			httpLines.push(
				`limit_conn_zone $npm_rl_global_key zone=npm_rl_global_conn:${global.zone_size_mb}m;`,
				`limit_conn_status ${global.status_code};`,
				`limit_conn_log_level ${global.log_level};`,
				`limit_conn npm_rl_global_conn ${global.limit_conn};`,
			);
		}
		httpLines.push("");
	}

	// Per-domain custom zones & maps
	for (const entry of customEntries) {
		const { domain, zoneKey, rule, hostType, hostId } = entry;
		httpLines.push(`# Per-domain rate limit for ${domain} (${hostType.replace(/_/g, " ")} #${hostId})`);

		let clientVar = "$npm_rl_global_client";
		if (rule.whitelist && rule.whitelist.length > 0) {
			const combinedWhitelist = [...new Set([...(global.whitelist || []), ...rule.whitelist])];
			httpLines.push(`geo $npm_rl_exempt_${zoneKey} {`, "  default 0;");
			for (const cidr of combinedWhitelist) {
				if (isValidWhitelistEntry(cidr)) {
					httpLines.push(`  ${cidr} 1;`);
				}
			}
			httpLines.push(
				"}",
				`map "$npm_rl_is_admin:$npm_rl_exempt_${zoneKey}" $npm_rl_client_${zoneKey} {`,
				'  "0:0" $binary_remote_addr;',
				'  default "";',
				"}",
			);
			clientVar = `$npm_rl_client_${zoneKey}`;
		}

		httpLines.push(
			`map $host $npm_rl_key_${zoneKey} {`,
			"  hostnames;",
			'  default "";',
			`  "${domain}" ${clientVar};`,
			"}",
		);

		if (rule.rate > 0) {
			httpLines.push(
				`limit_req_zone $npm_rl_key_${zoneKey} zone=npm_rl_${zoneKey}:${rule.zone_size_mb}m rate=${rule.rate}${rule.rate_unit};`,
			);
		}
		if (rule.limit_conn > 0) {
			httpLines.push(
				`limit_conn_zone $npm_rl_key_${zoneKey} zone=npm_rl_c_${zoneKey}:${rule.zone_size_mb}m;`,
			);
		}
		httpLines.push("");
	}

	// Per-host server-block include files
	for (const [fileName, info] of hostCustomMap.entries()) {
		const lines = [
			"# Generated by Nginx Proxy Manager - do not edit, this file is rewritten.",
			`# Per-domain rate limit directives for ${info.hostType.replace(/_/g, " ")} #${info.hostId}.`,
		];

		const reqEntries = info.entries.filter((e) => e.rule.rate > 0);
		const connEntries = info.entries.filter((e) => e.rule.limit_conn > 0);

		if (reqEntries.length > 0) {
			// Defining limit_req inside server{} disables inheritance from http{}, so
			// re-include the global zone when sibling domains on this host inherit it.
			if (globalHasReq && info.hasInheritDomain) {
				lines.push("  # Inherited global limit for other domains on this host");
				lines.push(`  ${buildLimitReqDirective("npm_rl_global", global)}`);
			}
			for (const entry of reqEntries) {
				lines.push(`  # Domain: ${entry.domain}`);
				lines.push(`  ${buildLimitReqDirective(`npm_rl_${entry.zoneKey}`, entry.rule)}`);
			}
			// nginx allows at most one limit_req_status / limit_req_log_level per server block
			lines.push(`  limit_req_status ${reqEntries[0].rule.status_code};`);
			lines.push(`  limit_req_log_level ${reqEntries[0].rule.log_level};`);
		}

		if (connEntries.length > 0) {
			if (globalHasConn && info.hasInheritDomain) {
				lines.push("  # Inherited global connection limit for other domains on this host");
				lines.push(`  limit_conn npm_rl_global_conn ${global.limit_conn};`);
			}
			for (const entry of connEntries) {
				lines.push(`  # Domain: ${entry.domain}`);
				lines.push(`  limit_conn npm_rl_c_${entry.zoneKey} ${entry.rule.limit_conn};`);
			}
			lines.push(`  limit_conn_status ${connEntries[0].rule.status_code};`);
			lines.push(`  limit_conn_log_level ${connEntries[0].rule.log_level};`);
		}

		lines.push("");
		hostConfigs.set(fileName, lines.join("\n"));
	}

	return {
		httpConfig: `${httpLines.join("\n")}\n`,
		hostConfigs,
	};
};

/**
 * Writes the generated rate limit files to `dir`, removing stale host files,
 * and returns whether anything on disk changed plus a snapshot for rollback.
 *
 * @param   {String} dir
 * @param   {{ httpConfig: String, hostConfigs: Map<String, String> }} generated
 * @returns {{ changed: Boolean, snapshot: Map<String, String> }}
 */
export const writeRateLimitFiles = (dir, generated) => {
	fs.mkdirSync(dir, { recursive: true });

	// Take a snapshot of all current .conf files in dir so callers can roll back
	// atomically if `nginx -t` fails.
	const snapshot = new Map();
	for (const file of fs.readdirSync(dir)) {
		if (file.endsWith(".conf")) {
			const full = path.join(dir, file);
			snapshot.set(file, fs.readFileSync(full, { encoding: "utf8" }));
		}
	}

	const expected = new Map();
	expected.set("http.conf", generated.httpConfig);
	for (const [fileName, content] of generated.hostConfigs.entries()) {
		expected.set(fileName, content);
	}

	let changed = false;

	for (const [fileName, content] of expected.entries()) {
		if (snapshot.get(fileName) !== content) {
			fs.writeFileSync(path.join(dir, fileName), content, { encoding: "utf8" });
			changed = true;
		}
	}

	for (const existingFile of snapshot.keys()) {
		if (!expected.has(existingFile)) {
			fs.rmSync(path.join(dir, existingFile), { force: true });
			changed = true;
		}
	}

	return { changed, snapshot };
};

/**
 * Restores a directory snapshot captured by `writeRateLimitFiles`.
 *
 * @param   {String}              dir
 * @param   {Map<String, String>} snapshot
 */
export const restoreRateLimitSnapshot = (dir, snapshot) => {
	fs.mkdirSync(dir, { recursive: true });
	for (const file of fs.readdirSync(dir)) {
		if (file.endsWith(".conf") && !snapshot.has(file)) {
			fs.rmSync(path.join(dir, file), { force: true });
		}
	}
	for (const [file, content] of snapshot.entries()) {
		fs.writeFileSync(path.join(dir, file), content, { encoding: "utf8" });
	}
};
