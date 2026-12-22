import fs from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { logMapFilePath } from "../lib/domain-log-map.js";
import errs from "../lib/error.js";
import {
	buildCombinedConfigText,
	expandNginxIncludes,
	readAllowedNginxFile,
} from "../lib/nginx-config-viewer.js";
import { assertHostRenderable } from "../lib/nginx-values.js";
import { getHostDomainRulesMap, hostRateLimitFileName, RATE_LIMIT_DIR } from "../lib/rate-limit.js";
import utils from "../lib/utils.js";
import internalDeadHost from "./dead-host.js";
import internalNginx from "./nginx.js";
import internalProxyHost from "./proxy-host.js";
import internalRedirectionHost from "./redirection-host.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DOMAIN_LOG_MAP_DIR = "/data/nginx/domains";
const MAIN_NGINX_CONF = "/etc/nginx/nginx.conf";

const HOST_TYPE_TO_FILE_TYPE = {
	proxy: "proxy_host",
	redirection: "redirection_host",
	dead: "dead_host",
};

/**
 * Renders an in-memory preview of a host's nginx config (used when the host is
 * currently disabled and therefore has no active .conf file on disk).
 *
 * @param   {String} fileHostType  proxy_host | redirection_host | dead_host
 * @param   {Object} hostRow
 * @returns {Promise<String|null>}
 */
const renderPreviewConfig = async (fileHostType, hostRow) => {
	try {
		const host = JSON.parse(JSON.stringify(hostRow));
		host.enabled = true;
		await internalNginx.loadRenderRelations(fileHostType, host);
		assertHostRenderable(fileHostType, host);

		const template = fs.readFileSync(`${__dirname}/../templates/${fileHostType}.conf`, { encoding: "utf8" });
		const renderEngine = utils.getRenderEngine();

		host.use_default_location = true;
		if (typeof host.advanced_config !== "undefined" && host.advanced_config) {
			host.use_default_location = !internalNginx.advancedConfigHasDefaultLocation(host.advanced_config);
		}
		if (fileHostType === "redirection_host" && !["http", "https"].includes(String(host.forward_scheme).toLowerCase())) {
			host.forward_scheme = "$scheme";
		}
		if (host.locations) {
			const renderedLocations = await internalNginx.renderLocations(host);
			if (host.locations.some((loc) => loc.path === "/")) {
				host.use_default_location = false;
			}
			host.locations = renderedLocations;
		}
		host.ipv6 = internalNginx.ipv6Enabled();

		return await renderEngine.parseAndRender(template, host);
	} catch {
		return null;
	}
};

const loadAllHttpHosts = async (access) => {
	const [proxyHosts, redirectionHosts, deadHosts] = await Promise.all([
		internalProxyHost.getAll(access),
		internalRedirectionHost.getAll(access),
		internalDeadHost.getAll(access),
	]);
	return { proxy: proxyHosts, redirection: redirectionHosts, dead: deadHosts };
};

const buildConfigResponse = async ({ domain, hostType, host, expandIncludes }) => {
	const fileHostType = HOST_TYPE_TO_FILE_TYPE[hostType];
	const configPath = internalNginx.getConfigName(fileHostType, host.id);
	const errConfigPath = `${configPath}.err`;

	const activeFile = readAllowedNginxFile(configPath);
	const errFile = !activeFile.exists ? readAllowedNginxFile(errConfigPath) : { exists: false, content: "" };

	let source = "missing";
	let serverRaw = "";
	let effectivePath = configPath;

	if (activeFile.exists) {
		source = "active";
		serverRaw = activeFile.content;
	} else if (errFile.exists) {
		source = "error";
		serverRaw = errFile.content;
		effectivePath = errConfigPath;
	} else {
		const preview = await renderPreviewConfig(fileHostType, host);
		if (preview) {
			source = "preview";
			serverRaw = preview;
		}
	}

	const serverContent = expandIncludes && serverRaw ? expandNginxIncludes(serverRaw) : serverRaw;

	const logMapPath = logMapFilePath(DOMAIN_LOG_MAP_DIR, fileHostType, host.id);
	const logMapFile = readAllowedNginxFile(logMapPath);

	const rateLimitHostPath = `${RATE_LIMIT_DIR}/${hostRateLimitFileName(fileHostType, host.id)}`;
	const rateLimitHostFile = readAllowedNginxFile(rateLimitHostPath);

	const rateLimitHttpPath = `${RATE_LIMIT_DIR}/http.conf`;
	const rateLimitHttpFile = readAllowedNginxFile(rateLimitHttpPath);

	const mainNginxFile = readAllowedNginxFile(MAIN_NGINX_CONF);

	const sections = [
		{
			id: "server",
			title: "Server Block",
			path: effectivePath,
			exists: activeFile.exists || errFile.exists,
			content: serverContent,
		},
		{
			id: "domain_log_map",
			title: "Per-Domain Access Log Map (http)",
			path: logMapPath,
			exists: logMapFile.exists,
			content: logMapFile.content,
		},
		{
			id: "rate_limit_host",
			title: "Host Rate Limit Directives (server)",
			path: rateLimitHostPath,
			exists: rateLimitHostFile.exists,
			content: rateLimitHostFile.content,
		},
		{
			id: "rate_limit_http",
			title: "Rate Limit Zones & Maps (http)",
			path: rateLimitHttpPath,
			exists: rateLimitHttpFile.exists,
			content: rateLimitHttpFile.content,
		},
		{
			id: "nginx_main",
			title: "Main nginx.conf",
			path: MAIN_NGINX_CONF,
			exists: mainNginxFile.exists,
			content: mainNginxFile.content,
		},
	];

	const primaryDomain = domain || (Array.isArray(host.domain_names) && host.domain_names[0]) || `${hostType}#${host.id}`;
	const combinedConfig = buildCombinedConfigText({
		domain: primaryDomain,
		hostType,
		hostId: host.id,
		sections,
	});

	return {
		domain: primaryDomain,
		host_type: hostType,
		host_id: host.id,
		domain_names: Array.isArray(host.domain_names) ? host.domain_names : [],
		enabled: Boolean(host.enabled),
		online: host.meta?.nginx_online !== false && Boolean(host.enabled),
		nginx_err: host.meta?.nginx_err || null,
		config_path: effectivePath,
		source,
		includes_expanded: Boolean(expandIncludes),
		combined_config: combinedConfig,
		sections,
	};
};

const internalNginxConfig = {
	/**
	 * Lists every domain across proxy, redirection and 404 hosts along with its
	 * owning host metadata and rate limit mode.
	 *
	 * @param   {Access} access
	 * @returns {Promise<{ domains: Array }>}
	 */
	listDomains: async (access) => {
		await access.can("nginx_config:get");
		const hostsByType = await loadAllHttpHosts(access);
		const seen = new Map();

		for (const [hostType, rows] of Object.entries(hostsByType)) {
			const fileHostType = HOST_TYPE_TO_FILE_TYPE[hostType];
			for (const row of rows) {
				const rulesMap = getHostDomainRulesMap(row);
				const configPath = internalNginx.getConfigName(fileHostType, row.id);
				const hasErrFile = fs.existsSync(`${configPath}.err`);

				for (const domain of Array.isArray(row.domain_names) ? row.domain_names : []) {
					if (!seen.has(domain)) {
						const rule = rulesMap.get(domain.toLowerCase());
						seen.set(domain, {
							domain,
							host_type: hostType,
							host_id: row.id,
							enabled: Boolean(row.enabled),
							online: row.meta?.nginx_online !== false && Boolean(row.enabled),
							has_error_config: hasErrFile,
							rate_limit_mode: rule ? rule.mode : "inherit",
						});
					}
				}
			}
		}

		return {
			domains: [...seen.values()].sort((a, b) => a.domain.localeCompare(b.domain)),
		};
	},

	/**
	 * Returns the full Nginx configuration for a single domain, resolved via the DB allow-list.
	 *
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {String}  data.domain
	 * @param   {Boolean} [data.expand_includes=false]
	 * @returns {Promise<Object>}
	 */
	getByDomain: async (access, data) => {
		await access.can("nginx_config:get");
		const hostsByType = await loadAllHttpHosts(access);
		const target = String(data.domain || "").toLowerCase();

		for (const [hostType, rows] of Object.entries(hostsByType)) {
			for (const row of rows) {
				const matched = (row.domain_names || []).find((d) => String(d).toLowerCase() === target);
				if (matched) {
					return buildConfigResponse({
						domain: matched,
						hostType,
						host: row,
						expandIncludes: Boolean(data.expand_includes),
					});
				}
			}
		}

		throw new errs.ItemNotFoundError(data.domain);
	},

	/**
	 * Returns the full Nginx configuration for a specific host by type and id.
	 *
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {String}  data.host_type        proxy | redirection | dead
	 * @param   {Number}  data.host_id
	 * @param   {Boolean} [data.expand_includes=false]
	 * @returns {Promise<Object>}
	 */
	getByHost: async (access, data) => {
		await access.can("nginx_config:get");

		let host;
		if (data.host_type === "proxy") {
			host = await internalProxyHost.get(access, {
				id: data.host_id,
				expand: ["owner", "certificate", "access_list.[clients,items]"],
			});
		} else if (data.host_type === "redirection") {
			host = await internalRedirectionHost.get(access, {
				id: data.host_id,
				expand: ["owner", "certificate"],
			});
		} else if (data.host_type === "dead") {
			host = await internalDeadHost.get(access, {
				id: data.host_id,
				expand: ["owner", "certificate"],
			});
		} else {
			throw new errs.ValidationError(`Unsupported host type: ${data.host_type}`);
		}

		return buildConfigResponse({
			domain: Array.isArray(host.domain_names) ? host.domain_names[0] : "",
			hostType: data.host_type,
			host,
			expandIncludes: Boolean(data.expand_includes),
		});
	},
};

export default internalNginxConfig;
