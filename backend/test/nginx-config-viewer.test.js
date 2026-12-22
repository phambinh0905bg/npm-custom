import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	buildCombinedConfigText,
	expandNginxIncludes,
	isAllowedNginxPath,
	readAllowedNginxFile,
} from "../lib/nginx-config-viewer.js";

describe("nginx-config-viewer safe file reading and include expansion", () => {
	it("enforces strict directory allow-list and rejects traversal or symlink escapes", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "npm-cfg-test-"));
		const etcNginx = path.join(root, "etc_nginx");
		const dataNginx = path.join(root, "data_nginx");
		const secretDir = path.join(root, "secret");
		fs.mkdirSync(etcNginx, { recursive: true });
		fs.mkdirSync(dataNginx, { recursive: true });
		fs.mkdirSync(secretDir, { recursive: true });

		const allowedFile = path.join(dataNginx, "proxy_host-1.conf");
		const secretFile = path.join(secretDir, "htpasswd");
		const symlinkEscape = path.join(dataNginx, "escape.conf");

		fs.writeFileSync(allowedFile, "server {}\n", "utf8");
		fs.writeFileSync(secretFile, "admin:secret\n", "utf8");
		fs.symlinkSync(secretFile, symlinkEscape);

		const roots = [etcNginx, dataNginx];
		try {
			assert.equal(isAllowedNginxPath(allowedFile, roots), true);
			assert.equal(isAllowedNginxPath(secretFile, roots), false);
			assert.equal(isAllowedNginxPath(path.join(dataNginx, "../secret/htpasswd"), roots), false);
			assert.equal(isAllowedNginxPath(symlinkEscape, roots), false);

			assert.equal(readAllowedNginxFile(allowedFile, roots).exists, true);
			assert.equal(readAllowedNginxFile(symlinkEscape, roots).exists, false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("expands relative includes, [.] optional includes, and skips missing or blocked includes", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "npm-cfg-expand-"));
		const etcNginx = path.join(root, "etc_nginx");
		const includeDir = path.join(etcNginx, "conf.d", "include");
		const dataNginx = path.join(root, "data_nginx");
		const rateDir = path.join(dataNginx, "rate_limit");
		const secretFile = path.join(root, "secret.conf");

		fs.mkdirSync(includeDir, { recursive: true });
		fs.mkdirSync(rateDir, { recursive: true });
		fs.writeFileSync(path.join(includeDir, "proxy.conf"), "proxy_pass $forward_scheme://$server:$port;\n", "utf8");
		fs.writeFileSync(path.join(rateDir, "host_proxy_1.conf"), "limit_req zone=npm_rl_p_1_0 burst=10 nodelay;\n", "utf8");
		fs.writeFileSync(secretFile, "secret_token 123;\n", "utf8");

		const serverConf = [
			"server {",
			`  include ${rateDir}/host_proxy_1[.]conf;`,
			`  include ${dataNginx}/custom/server_proxy[.]conf;`,
			`  include ${secretFile};`,
			"  location / {",
			"    include conf.d/include/proxy.conf;",
			"  }",
			"}",
		].join("\n");

		try {
			const expanded = expandNginxIncludes(serverConf, {
				baseDir: etcNginx,
				allowedRoots: [etcNginx, dataNginx],
			});

			assert.match(expanded, /# >>> begin include: .*host_proxy_1\.conf/);
			assert.match(expanded, /limit_req zone=npm_rl_p_1_0 burst=10 nodelay;/);
			assert.match(expanded, /server_proxy\[\.\]conf; \(file not present\)/);
			assert.match(expanded, /skipped: outside allowed nginx directories/);
			assert.doesNotMatch(expanded, /secret_token/);
			assert.match(expanded, /proxy_pass \$forward_scheme:\/\/\$server:\$port;/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("prevents circular include loops safely", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "npm-cfg-loop-"));
		const a = path.join(root, "a.conf");
		const b = path.join(root, "b.conf");
		fs.writeFileSync(a, `include ${b};\n`, "utf8");
		fs.writeFileSync(b, `include ${a};\n`, "utf8");

		try {
			const expanded = expandNginxIncludes(`include ${a};`, {
				baseDir: root,
				allowedRoots: [root],
				maxDepth: 5,
			});
			assert.match(expanded, /already expanded/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("assembles a readable combined domain config from sections", () => {
		const combined = buildCombinedConfigText({
			domain: "app.example.com",
			hostType: "proxy",
			hostId: 7,
			sections: [
				{ id: "server", title: "Server Block", path: "/data/nginx/proxy_host/7.conf", content: "server {}" },
				{
					id: "domain_log_map",
					title: "Per-Domain Access Log Map (http)",
					path: "/data/nginx/domains/proxy_host-7.conf",
					content: "map $host $npm_domain_log_proxy_7 {}",
				},
				{
					id: "rate_limit_http",
					title: "Rate Limit Zones & Maps (http)",
					path: "/data/nginx/rate_limit/http.conf",
					content: "limit_req_zone $npm_rl_global_key zone=npm_rl_global:10m rate=30r/s;",
				},
			],
		});

		assert.match(combined, /Full Nginx Configuration for domain: app\.example\.com/);
		assert.match(combined, /limit_req_zone/);
		assert.match(combined, /map \$host \$npm_domain_log_proxy_7/);
		assert.match(combined, /server \{\}/);
	});
});
