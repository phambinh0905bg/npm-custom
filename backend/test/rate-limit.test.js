import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	buildLimitReqDirective,
	buildRateLimitConfigs,
	isValidWhitelistEntry,
	restoreRateLimitSnapshot,
	validateAndNormalizeGlobalSetting,
	validateAndNormalizeHostRateLimit,
	writeRateLimitFiles,
} from "../lib/rate-limit.js";
import apiValidator from "../lib/validator/api.js";
import { getCompiledSchema, getValidationSchema } from "../schema/index.js";

describe("rate-limit validation and config generation", () => {
	it("accepts valid IPv4, IPv6, and CIDR whitelist entries and rejects injections", () => {
		assert.equal(isValidWhitelistEntry("127.0.0.1"), true);
		assert.equal(isValidWhitelistEntry("10.0.0.0/8"), true);
		assert.equal(isValidWhitelistEntry("192.168.1.5/32"), true);
		assert.equal(isValidWhitelistEntry("::1"), true);
		assert.equal(isValidWhitelistEntry("2001:db8::/32"), true);

		assert.equal(isValidWhitelistEntry("10.0.0.0/33"), false);
		assert.equal(isValidWhitelistEntry("2001:db8::/129"), false);
		assert.equal(isValidWhitelistEntry("example.com"), false);
		assert.equal(isValidWhitelistEntry("127.0.0.1; allow all"), false);
		assert.equal(isValidWhitelistEntry("127.0.0.1\n}"), false);
		assert.equal(isValidWhitelistEntry(""), false);
	});

	it("validates global rate limit settings including delay/burst bounds", () => {
		const valid = validateAndNormalizeGlobalSetting("enabled", {
			rate: 50,
			rate_unit: "r/s",
			burst: 20,
			delay_mode: "delay",
			delay: 10,
			limit_conn: 15,
			status_code: 429,
			log_level: "warn",
			zone_size_mb: 10,
			whitelist: ["127.0.0.1", "10.0.0.0/8", "127.0.0.1"],
		});
		assert.equal(valid.value, "enabled");
		assert.deepEqual(valid.meta.whitelist, ["127.0.0.1", "10.0.0.0/8"]);

		assert.throws(
			() =>
				validateAndNormalizeGlobalSetting("enabled", {
					rate: 0,
					limit_conn: 0,
				}),
			/greater than 0/,
		);

		assert.throws(
			() =>
				validateAndNormalizeGlobalSetting("enabled", {
					rate: 10,
					burst: 5,
					delay_mode: "delay",
					delay: 5,
				}),
			/delay must be between 1 and 4/,
		);

		assert.throws(
			() =>
				validateAndNormalizeGlobalSetting("enabled", {
					rate: 10,
					whitelist: ["127.0.0.1; return 200;"],
				}),
			/Invalid IP or CIDR/,
		);
	});

	it("normalizes per-domain host rules and omits inherit or removed domains", () => {
		const normalized = validateAndNormalizeHostRateLimit(
			{
				domains: [
					{ domain: "a.example.com", mode: "inherit" },
					{ domain: "B.EXAMPLE.COM", mode: "off" },
					{
						domain: "c.example.com",
						mode: "custom",
						rate: 10,
						rate_unit: "r/m",
						burst: 5,
						delay_mode: "nodelay",
						limit_conn: 0,
					},
					{ domain: "removed.example.com", mode: "off" },
				],
			},
			["a.example.com", "b.example.com", "c.example.com"],
		);

		assert.equal(normalized.domains.length, 2);
		assert.deepEqual(normalized.domains[0], { domain: "b.example.com", mode: "off" });
		assert.equal(normalized.domains[1].domain, "c.example.com");
		assert.equal(normalized.domains[1].mode, "custom");
		assert.equal(normalized.domains[1].rate, 10);
		assert.equal(normalized.domains[1].rate_unit, "r/m");
	});

	it("formats limit_req directives cleanly for all burst/delay modes", () => {
		assert.equal(buildLimitReqDirective("z", { rate: 0, burst: 10, delay_mode: "nodelay" }), null);
		assert.equal(buildLimitReqDirective("z", { rate: 10, burst: 0, delay_mode: "nodelay" }), "limit_req zone=z;");
		assert.equal(
			buildLimitReqDirective("z", { rate: 10, burst: 20, delay_mode: "nodelay" }),
			"limit_req zone=z burst=20 nodelay;",
		);
		assert.equal(
			buildLimitReqDirective("z", { rate: 10, burst: 20, delay_mode: "delay", delay: 8 }),
			"limit_req zone=z burst=20 delay=8;",
		);
		assert.equal(
			buildLimitReqDirective("z", { rate: 10, burst: 20, delay_mode: "strict" }),
			"limit_req zone=z burst=20;",
		);
	});

	it("generates minimal http.conf when global and per-domain limits are disabled", () => {
		const res = buildRateLimitConfigs({
			globalConfig: { enabled: false },
			hosts: [{ hostType: "proxy_host", id: 1, enabled: true, domain_names: ["a.example.com"], meta: {} }],
		});
		assert.match(res.httpConfig, /currently disabled/);
		assert.equal(res.hostConfigs.size, 0);
	});

	it("generates accurate multi-domain override, bypass, and inherit directives", () => {
		const res = buildRateLimitConfigs({
			globalConfig: {
				enabled: true,
				rate: 30,
				rate_unit: "r/s",
				burst: 20,
				delay_mode: "nodelay",
				delay: 0,
				limit_conn: 50,
				status_code: 429,
				log_level: "warn",
				zone_size_mb: 10,
				whitelist: ["127.0.0.1"],
			},
			hosts: [
				{
					hostType: "proxy_host",
					id: 1,
					enabled: true,
					domain_names: ["media.example.com", "scribd.example.com", "tool.example.com"],
					meta: {
						rate_limit: {
							domains: [
								{
									domain: "media.example.com",
									mode: "custom",
									rate: 5,
									rate_unit: "r/s",
									burst: 10,
									delay_mode: "delay",
									delay: 4,
									limit_conn: 12,
									status_code: 429,
									log_level: "error",
									zone_size_mb: 2,
									whitelist: ["192.168.1.0/24"],
								},
								{
									domain: "tool.example.com",
									mode: "off",
								},
							],
						},
					},
				},
			],
		});

		// Admin UI is always excluded from rate limiting to prevent admin lockout
		assert.match(res.httpConfig, /map \$server_name \$npm_rl_is_admin/);
		assert.match(res.httpConfig, /"nginxproxymanager" 1;/);
		assert.match(res.httpConfig, /"0:0" \$binary_remote_addr;/);

		// Global map skips both custom ("media") and off ("tool") domains
		assert.match(res.httpConfig, /"media\.example\.com" "";/);
		assert.match(res.httpConfig, /"tool\.example\.com" "";/);
		assert.doesNotMatch(res.httpConfig, /"scribd\.example\.com" "";/);

		// Domain-specific whitelist combines global + domain whitelist
		assert.match(res.httpConfig, /geo \$npm_rl_exempt_p_1_0/);
		assert.match(res.httpConfig, /127\.0\.0\.1 1;/);
		assert.match(res.httpConfig, /192\.168\.1\.0\/24 1;/);
		assert.match(res.httpConfig, /zone=npm_rl_p_1_0:2m rate=5r\/s;/);
		assert.match(res.httpConfig, /zone=npm_rl_c_p_1_0:2m;/);

		// Host file re-includes global for sibling inherit domain ("scribd") alongside custom domain ("media")
		const hostConf = res.hostConfigs.get("host_proxy_1.conf");
		assert.ok(hostConf, "expected host_proxy_1.conf to be generated");
		assert.match(hostConf, /limit_req zone=npm_rl_global burst=20 nodelay;/);
		assert.match(hostConf, /limit_req zone=npm_rl_p_1_0 burst=10 delay=4;/);
		assert.match(hostConf, /limit_conn npm_rl_global_conn 50;/);
		assert.match(hostConf, /limit_conn npm_rl_c_p_1_0 12;/);
		assert.equal(hostConf.match(/limit_req_status/g)?.length, 1);
		assert.equal(hostConf.match(/limit_conn_status/g)?.length, 1);
	});

	it("preserves explicit inherit domains when a wildcard domain bypasses global limit", () => {
		const res = buildRateLimitConfigs({
			globalConfig: { enabled: true, rate: 20, rate_unit: "r/s", burst: 10, delay_mode: "nodelay" },
			hosts: [
				{
					hostType: "proxy_host",
					id: 1,
					enabled: true,
					domain_names: ["*.example.com"],
					meta: { rate_limit: { domains: [{ domain: "*.example.com", mode: "off" }] } },
				},
				{
					hostType: "proxy_host",
					id: 2,
					enabled: true,
					domain_names: ["api.example.com"],
					meta: {},
				},
			],
		});

		assert.match(res.httpConfig, /"api\.example\.com" \$npm_rl_global_client;/);
		assert.match(res.httpConfig, /"\*\.example\.com" "";/);
	});

	it("writes files idempotently and restores snapshot on rollback", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-rl-test-"));
		try {
			const gen1 = {
				httpConfig: "# v1\n",
				hostConfigs: new Map([["host_proxy_1.conf", "# h1\n"]]),
			};
			const first = writeRateLimitFiles(dir, gen1);
			assert.equal(first.changed, true);

			// Second write with identical content is a no-op
			const second = writeRateLimitFiles(dir, gen1);
			assert.equal(second.changed, false);

			// Third write changes http.conf and drops host_proxy_1.conf, adds host_proxy_2.conf
			const gen2 = {
				httpConfig: "# v2\n",
				hostConfigs: new Map([["host_proxy_2.conf", "# h2\n"]]),
			};
			const third = writeRateLimitFiles(dir, gen2);
			assert.equal(third.changed, true);
			assert.equal(fs.existsSync(path.join(dir, "host_proxy_1.conf")), false);
			assert.equal(fs.existsSync(path.join(dir, "host_proxy_2.conf")), true);

			// Roll back to snapshot before third write
			restoreRateLimitSnapshot(dir, third.snapshot);
			assert.equal(fs.readFileSync(path.join(dir, "http.conf"), "utf8"), "# v1\n");
			assert.equal(fs.readFileSync(path.join(dir, "host_proxy_1.conf"), "utf8"), "# h1\n");
			assert.equal(fs.existsSync(path.join(dir, "host_proxy_2.conf")), false);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("accepts rate-limit payload through OpenAPI PUT /settings/{settingID} schema", async () => {
		await getCompiledSchema();
		const schema = getValidationSchema("/settings/{settingID}", "put");
		const payload = await apiValidator(schema, {
			value: "enabled",
			meta: {
				rate: 30,
				rate_unit: "r/s",
				burst: 20,
				delay_mode: "nodelay",
				delay: 10,
				limit_conn: 10,
				status_code: 429,
				log_level: "warn",
				zone_size_mb: 10,
				whitelist: ["127.0.0.1"],
			},
		});
		assert.equal(payload.value, "enabled");
		assert.equal(payload.meta.rate, 30);
	});
});
