import { useFormikContext } from "formik";
import { useState } from "react";
import type {
	DomainRateLimitRule,
	RateLimitDelayMode,
	RateLimitLogLevel,
	RateLimitMode,
	RateLimitStatusCode,
	RateLimitUnit,
} from "src/api/backend";
import { intl, T } from "src/locale";

const DEFAULT_CUSTOM_RULE: Omit<Required<DomainRateLimitRule>, "domain" | "mode"> = {
	rate: 30,
	rateUnit: "r/s",
	burst: 20,
	delayMode: "nodelay",
	delay: 10,
	limitConn: 0,
	statusCode: 429,
	logLevel: "warn",
	zoneSizeMb: 2,
	whitelist: [],
};

const parseWhitelistText = (text: string): string[] =>
	text
		.split(/[\n,]+/)
		.map((s) => s.trim())
		.filter(Boolean);

const summarizeRule = (rule: DomainRateLimitRule | undefined): { badgeClass: string; text: string } => {
	if (!rule || rule.mode === "inherit") {
		return {
			badgeClass: "bg-secondary-lt",
			text: intl.formatMessage({ id: "rate-limit.mode.inherit" }),
		};
	}
	if (rule.mode === "off") {
		return {
			badgeClass: "bg-yellow-lt",
			text: intl.formatMessage({ id: "rate-limit.mode.off" }),
		};
	}
	const parts: string[] = [];
	if ((rule.rate ?? 0) > 0) {
		parts.push(`${rule.rate}${rule.rateUnit || "r/s"}`);
		if ((rule.burst ?? 0) > 0) {
			parts.push(`burst ${rule.burst}`);
		}
	}
	if ((rule.limitConn ?? 0) > 0) {
		parts.push(`${rule.limitConn} conn`);
	}
	return {
		badgeClass: "bg-azure-lt",
		text: parts.length ? parts.join(", ") : intl.formatMessage({ id: "rate-limit.mode.custom" }),
	};
};

export function RateLimitFields() {
	const { values, setFieldValue } = useFormikContext<any>();
	const [whitelistDrafts, setWhitelistDrafts] = useState<Record<string, string>>({});
	const domainNames: string[] = Array.isArray(values.domainNames)
		? values.domainNames.filter((d: unknown) => typeof d === "string" && d.trim() !== "")
		: [];

	const currentDomains: DomainRateLimitRule[] = Array.isArray(values?.meta?.rateLimit?.domains)
		? values.meta.rateLimit.domains
		: [];

	const getRuleForDomain = (domain: string): DomainRateLimitRule => {
		const lower = domain.toLowerCase();
		const existing = currentDomains.find((r) => r.domain?.toLowerCase() === lower);
		if (!existing) {
			return { domain: lower, mode: "inherit" };
		}
		return existing;
	};

	const updateDomainsList = (nextDomains: DomainRateLimitRule[]) => {
		const filtered = nextDomains.filter((item) => item.mode !== "inherit");
		const nextMeta = { ...(values.meta || {}) };
		if (filtered.length > 0) {
			nextMeta.rateLimit = { domains: filtered };
		} else {
			delete nextMeta.rateLimit;
		}
		setFieldValue("meta", nextMeta);
	};

	const upsertDomainRule = (domain: string, updater: (prev: DomainRateLimitRule) => DomainRateLimitRule) => {
		const lower = domain.toLowerCase();
		const existing = getRuleForDomain(domain);
		const updated = updater(existing);
		const others = currentDomains.filter((r) => r.domain?.toLowerCase() !== lower);
		updateDomainsList([...others, { ...updated, domain: lower }]);
	};

	const setMode = (domain: string, mode: RateLimitMode) => {
		upsertDomainRule(domain, (prev) => {
			if (mode === "inherit") {
				return { domain: domain.toLowerCase(), mode: "inherit" };
			}
			if (mode === "off") {
				return { domain: domain.toLowerCase(), mode: "off" };
			}
			return {
				...DEFAULT_CUSTOM_RULE,
				...prev,
				domain: domain.toLowerCase(),
				mode: "custom",
			};
		});
	};

	const copyRuleToAll = (sourceDomain: string) => {
		const source = getRuleForDomain(sourceDomain);
		const sourceKey = sourceDomain.toLowerCase();
		const sourceDraft =
			whitelistDrafts[sourceKey] ?? (Array.isArray(source.whitelist) ? source.whitelist.join("\n") : "");
		const nextDrafts: Record<string, string> = {};
		const next: DomainRateLimitRule[] = domainNames.map((d) => {
			const k = d.toLowerCase();
			nextDrafts[k] = sourceDraft;
			return {
				...source,
				domain: k,
			};
		});
		setWhitelistDrafts((prev) => ({ ...prev, ...nextDrafts }));
		updateDomainsList(next);
	};

	if (domainNames.length === 0) {
		return (
			<div className="alert alert-info mb-0">
				<T id="rate-limit.no-domains" />
			</div>
		);
	}

	return (
		<div>
			<p className="text-secondary small mb-3">
				<T id="rate-limit.host-description" />
			</p>
			<div className="d-flex flex-column gap-3">
				{domainNames.map((domain) => {
					const rule = getRuleForDomain(domain);
					const mode = rule.mode || "inherit";
					const summary = summarizeRule(rule);
					const idPrefix = `rl-${domain.replace(/[^a-z0-9]/gi, "_")}`;

					return (
						<div key={domain} className="card">
							<div className="card-header py-2 d-flex flex-wrap align-items-center justify-content-between gap-2">
								<div className="d-flex align-items-center gap-2">
									<span className="fw-bold font-monospace">{domain}</span>
									<span className={`badge ${summary.badgeClass}`}>{summary.text}</span>
								</div>
								<div className="d-flex align-items-center gap-2">
									{domainNames.length > 1 && (
										<button
											type="button"
											className="btn btn-sm btn-ghost-secondary"
											onClick={() => copyRuleToAll(domain)}
										>
											<T id="rate-limit.copy-to-all" />
										</button>
									)}
									<div className="btn-group btn-group-sm" role="group">
										{(["inherit", "custom", "off"] as RateLimitMode[]).map((m) => (
											<button
												key={m}
												type="button"
												className={`btn ${mode === m ? "btn-primary" : "btn-outline-secondary"}`}
												onClick={() => setMode(domain, m)}
											>
												<T id={`rate-limit.mode.${m}`} />
											</button>
										))}
									</div>
								</div>
							</div>

							{mode === "custom" && (
								<div className="card-body py-3">
									<div className="row g-3 align-items-end">
										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-rate`}>
												<T id="rate-limit.rate" />
											</label>
											<input
												id={`${idPrefix}-rate`}
												type="number"
												min={0}
												max={100000}
												className="form-control form-control-sm"
												value={rule.rate ?? DEFAULT_CUSTOM_RULE.rate}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														rate: Number(e.target.value) || 0,
													}))
												}
											/>
										</div>
										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-unit`}>
												<T id="rate-limit.unit" />
											</label>
											<select
												id={`${idPrefix}-unit`}
												className="form-select form-select-sm"
												value={rule.rateUnit || DEFAULT_CUSTOM_RULE.rateUnit}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														rateUnit: e.target.value as RateLimitUnit,
													}))
												}
											>
												<option value="r/s">
													{intl.formatMessage({ id: "rate-limit.unit.rps" })}
												</option>
												<option value="r/m">
													{intl.formatMessage({ id: "rate-limit.unit.rpm" })}
												</option>
											</select>
										</div>
										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-burst`}>
												<T id="rate-limit.burst" />
											</label>
											<input
												id={`${idPrefix}-burst`}
												type="number"
												min={0}
												max={100000}
												className="form-control form-control-sm"
												value={rule.burst ?? DEFAULT_CUSTOM_RULE.burst}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														burst: Number(e.target.value) || 0,
													}))
												}
											/>
										</div>

										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-delaymode`}>
												<T id="rate-limit.delay-mode" />
											</label>
											<select
												id={`${idPrefix}-delaymode`}
												className="form-select form-select-sm"
												value={rule.delayMode || DEFAULT_CUSTOM_RULE.delayMode}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														delayMode: e.target.value as RateLimitDelayMode,
													}))
												}
											>
												<option value="nodelay">
													{intl.formatMessage({ id: "rate-limit.delay-mode.nodelay" })}
												</option>
												<option value="delay">
													{intl.formatMessage({ id: "rate-limit.delay-mode.delay" })}
												</option>
												<option value="strict">
													{intl.formatMessage({ id: "rate-limit.delay-mode.strict" })}
												</option>
											</select>
										</div>

										{(rule.delayMode || DEFAULT_CUSTOM_RULE.delayMode) === "delay" && (
											<div className="col-sm-6">
												<label className="form-label small mb-1" htmlFor={`${idPrefix}-delay`}>
													<T id="rate-limit.delay" />
												</label>
												<input
													id={`${idPrefix}-delay`}
													type="number"
													min={1}
													max={Math.max(1, (rule.burst ?? DEFAULT_CUSTOM_RULE.burst) - 1)}
													className="form-control form-control-sm"
													value={rule.delay ?? DEFAULT_CUSTOM_RULE.delay}
													onChange={(e) =>
														upsertDomainRule(domain, (prev) => ({
															...prev,
															delay: Number(e.target.value) || 0,
														}))
													}
												/>
											</div>
										)}

										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-conn`}>
												<T id="rate-limit.limit-conn" />
											</label>
											<input
												id={`${idPrefix}-conn`}
												type="number"
												min={0}
												max={100000}
												className="form-control form-control-sm"
												value={rule.limitConn ?? DEFAULT_CUSTOM_RULE.limitConn}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														limitConn: Number(e.target.value) || 0,
													}))
												}
											/>
										</div>

										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-status`}>
												<T id="rate-limit.status-code" />
											</label>
											<select
												id={`${idPrefix}-status`}
												className="form-select form-select-sm"
												value={rule.statusCode ?? DEFAULT_CUSTOM_RULE.statusCode}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														statusCode: Number(e.target.value) as RateLimitStatusCode,
													}))
												}
											>
												<option value={429}>429 Too Many Requests</option>
												<option value={503}>503 Service Unavailable</option>
												<option value={403}>403 Forbidden</option>
												<option value={444}>444 No Response</option>
											</select>
										</div>

										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-loglevel`}>
												<T id="rate-limit.log-level" />
											</label>
											<select
												id={`${idPrefix}-loglevel`}
												className="form-select form-select-sm"
												value={rule.logLevel || DEFAULT_CUSTOM_RULE.logLevel}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														logLevel: e.target.value as RateLimitLogLevel,
													}))
												}
											>
												<option value="warn">warn</option>
												<option value="notice">notice</option>
												<option value="error">error</option>
												<option value="info">info</option>
											</select>
										</div>

										<div className="col-sm-6">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-zonesize`}>
												<T id="rate-limit.zone-size" />
											</label>
											<input
												id={`${idPrefix}-zonesize`}
												type="number"
												min={1}
												max={100}
												className="form-control form-control-sm"
												value={rule.zoneSizeMb ?? DEFAULT_CUSTOM_RULE.zoneSizeMb}
												onChange={(e) =>
													upsertDomainRule(domain, (prev) => ({
														...prev,
														zoneSizeMb: Number(e.target.value) || 2,
													}))
												}
											/>
										</div>

										<div className="col-12">
											<label className="form-label small mb-1" htmlFor={`${idPrefix}-whitelist`}>
												<T id="rate-limit.whitelist" />
											</label>
											<textarea
												id={`${idPrefix}-whitelist`}
												rows={2}
												className="form-control form-control-sm font-monospace"
												placeholder={"192.168.1.0/24"}
												value={
													whitelistDrafts[domain.toLowerCase()] ??
													(Array.isArray(rule.whitelist) ? rule.whitelist.join("\n") : "")
												}
												onChange={(e) => {
													const rawText = e.target.value;
													setWhitelistDrafts((prev) => ({
														...prev,
														[domain.toLowerCase()]: rawText,
													}));
													upsertDomainRule(domain, (prev) => ({
														...prev,
														whitelist: parseWhitelistText(rawText),
													}));
												}}
											/>
											<small className="form-hint">
												<T id="rate-limit.domain-whitelist-hint" />
											</small>
										</div>
									</div>
								</div>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}
