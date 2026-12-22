import fs from "node:fs";
import path from "node:path";

/**
 * Helpers for safely reading and expanding Nginx configuration files.
 *
 * Security boundary: only files strictly under ALLOWED_NGINX_ROOTS
 * (`/etc/nginx` and `/data/nginx`) may ever be read, and symlinks are resolved
 * with realpathSync before checking so an include cannot escape to SSL keys,
 * htpasswd files (/data/access), or system files.
 */

export const DEFAULT_ALLOWED_NGINX_ROOTS = ["/etc/nginx", "/data/nginx"];
export const DEFAULT_NGINX_BASE_DIR = "/etc/nginx";

const INCLUDE_LINE_RE = /^([ \t]*)include\s+([^;\s]+)\s*;\s*(?:#.*)?$/;

/**
 * Checks whether `candidatePath` (and its realpath when it exists) is strictly
 * within one of `allowedRoots`.
 *
 * @param   {String}   candidatePath
 * @param   {String[]} allowedRoots
 * @returns {Boolean}
 */
export const isAllowedNginxPath = (candidatePath, allowedRoots = DEFAULT_ALLOWED_NGINX_ROOTS) => {
	if (typeof candidatePath !== "string" || !candidatePath) {
		return false;
	}
	const resolved = path.resolve(candidatePath);
	const normalizedRoots = allowedRoots.map((root) => {
		try {
			return fs.realpathSync(root);
		} catch {
			return path.resolve(root);
		}
	});

	let target = resolved;
	try {
		target = fs.realpathSync(resolved);
	} catch {
		// File may not exist yet; check resolved lexical path against resolved roots
		const lexicalRoots = allowedRoots.map((r) => path.resolve(r));
		return lexicalRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
	}

	return normalizedRoots.some((root) => target === root || target.startsWith(`${root}${path.sep}`));
};

/**
 * Resolves an nginx `include` pattern (including NPM's `[.]` optional syntax
 * and simple `*` filename globs) to concrete file paths on disk.
 *
 * @param   {String}   rawPattern
 * @param   {String}   baseDir
 * @param   {String[]} allowedRoots
 * @returns {{ files: String[], blocked: Boolean }}
 */
export const resolveIncludePattern = (
	rawPattern,
	baseDir = DEFAULT_NGINX_BASE_DIR,
	allowedRoots = DEFAULT_ALLOWED_NGINX_ROOTS,
) => {
	// Strip surrounding quotes if present
	let pattern = rawPattern.trim();
	if ((pattern.startsWith('"') && pattern.endsWith('"')) || (pattern.startsWith("'") && pattern.endsWith("'"))) {
		pattern = pattern.slice(1, -1);
	}
	// NPM uses "[.]" in optional includes (e.g. server_proxy[.]conf) so nginx skips missing files
	const unescaped = pattern.replace(/\[\.\]/g, ".");
	const fullPattern = path.isAbsolute(unescaped) ? path.resolve(unescaped) : path.resolve(baseDir, unescaped);

	// Simple wildcard in basename (e.g. /data/nginx/domains/*.conf)
	if (fullPattern.includes("*")) {
		const dir = path.dirname(fullPattern);
		const fileGlob = path.basename(fullPattern);
		if (!isAllowedNginxPath(dir, allowedRoots)) {
			return { files: [], blocked: true };
		}
		if (!fs.existsSync(dir)) {
			return { files: [], blocked: false };
		}
		const globRe = new RegExp(`^${fileGlob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
		let entries = [];
		try {
			entries = fs
				.readdirSync(dir)
				.filter((name) => globRe.test(name))
				.sort();
		} catch {
			return { files: [], blocked: false };
		}
		const files = [];
		for (const name of entries) {
			const candidate = path.join(dir, name);
			if (isAllowedNginxPath(candidate, allowedRoots)) {
				try {
					if (fs.statSync(candidate).isFile()) {
						files.push(candidate);
					}
				} catch {
					// ignore unreadable entry
				}
			}
		}
		return { files, blocked: false };
	}

	if (!isAllowedNginxPath(fullPattern, allowedRoots)) {
		return { files: [], blocked: true };
	}
	try {
		if (fs.existsSync(fullPattern) && fs.statSync(fullPattern).isFile()) {
			return { files: [fullPattern], blocked: false };
		}
	} catch {
		// ignore stat errors
	}
	return { files: [], blocked: false };
};

/**
 * Expands `include ...;` directives inside an nginx config snippet up to `maxDepth`.
 *
 * @param   {String}   content
 * @param   {Object}   [options]
 * @param   {String}   [options.baseDir]
 * @param   {String[]} [options.allowedRoots]
 * @param   {Number}   [options.maxDepth=3]
 * @param   {Set}      [options.visited]
 * @returns {String}
 */
export const expandNginxIncludes = (
	content,
	{
		baseDir = DEFAULT_NGINX_BASE_DIR,
		allowedRoots = DEFAULT_ALLOWED_NGINX_ROOTS,
		maxDepth = 3,
		visited = new Set(),
	} = {},
) => {
	if (typeof content !== "string" || !content) {
		return "";
	}

	const lines = content.split("\n");
	const out = [];

	for (const line of lines) {
		const match = INCLUDE_LINE_RE.exec(line);
		if (!match) {
			out.push(line);
			continue;
		}

		const indent = match[1];
		const rawTarget = match[2];

		if (maxDepth <= 0) {
			out.push(`${indent}# ${line.trim()} (include depth limit reached)`);
			continue;
		}

		const { files, blocked } = resolveIncludePattern(rawTarget, baseDir, allowedRoots);
		if (blocked) {
			out.push(`${indent}# ${line.trim()} (skipped: outside allowed nginx directories)`);
			continue;
		}
		if (files.length === 0) {
			out.push(`${indent}# ${line.trim()} (file not present)`);
			continue;
		}

		for (const filePath of files) {
			if (visited.has(filePath)) {
				out.push(`${indent}# include ${filePath}; (already expanded)`);
				continue;
			}
			let rawIncluded = "";
			try {
				rawIncluded = fs.readFileSync(filePath, { encoding: "utf8" });
			} catch {
				out.push(`${indent}# include ${filePath}; (unreadable)`);
				continue;
			}

			const nextVisited = new Set(visited);
			nextVisited.add(filePath);
			const expanded = expandNginxIncludes(rawIncluded, {
				baseDir,
				allowedRoots,
				maxDepth: maxDepth - 1,
				visited: nextVisited,
			});

			out.push(`${indent}# >>> begin include: ${filePath}`);
			const bodyLines = expanded.replace(/\n$/, "").split("\n");
			for (const bLine of bodyLines) {
				out.push(bLine ? `${indent}${bLine}` : "");
			}
			out.push(`${indent}# <<< end include: ${filePath}`);
		}
	}

	return out.join("\n");
};

/**
 * Reads an allowed nginx config file if it exists on disk.
 *
 * @param   {String}   filePath
 * @param   {String[]} [allowedRoots]
 * @returns {{ exists: Boolean, content: String }}
 */
export const readAllowedNginxFile = (filePath, allowedRoots = DEFAULT_ALLOWED_NGINX_ROOTS) => {
	if (!isAllowedNginxPath(filePath, allowedRoots)) {
		return { exists: false, content: "" };
	}
	try {
		if (!fs.existsSync(filePath)) {
			return { exists: false, content: "" };
		}
		return {
			exists: true,
			content: fs.readFileSync(filePath, { encoding: "utf8" }),
		};
	} catch {
		return { exists: false, content: "" };
	}
};

/**
 * Extracts only the http-level rate limit directives relevant to `domain`
 * (global whitelist/key/zone + this domain's custom zone/map if present)
 * for concise inspection in the combined domain view.
 *
 * @param   {String} httpContent
 * @param   {String} domain
 * @returns {String}
 */
export const buildCombinedConfigText = ({ domain, hostType, hostId, sections }) => {
	const header = [
		"# ==============================================================================",
		`# Full Nginx Configuration for domain: ${domain}`,
		`# Owning host: ${hostType} #${hostId}`,
		"# ==============================================================================",
		"",
	];

	const orderedIds = ["rate_limit_http", "domain_log_map", "server"];
	const parts = [...header];

	for (const id of orderedIds) {
		const sec = sections.find((s) => s.id === id);
		if (!sec?.content) {
			continue;
		}
		parts.push(
			"# ------------------------------------------------------------------------------",
			`# [${sec.title}] ${sec.path}`,
			"# ------------------------------------------------------------------------------",
			sec.content.replace(/\n+$/, ""),
			"",
		);
	}

	return `${parts.join("\n").replace(/\n+$/, "")}\n`;
};
