import { Field, Form, Formik } from "formik";
import { type ReactNode, useState } from "react";
import { Alert } from "react-bootstrap";
import type { RateLimitDelayMode, RateLimitLogLevel, RateLimitStatusCode, RateLimitUnit } from "src/api/backend";
import { Button, Loading } from "src/components";
import { useSetSetting, useSetting } from "src/hooks";
import { intl, T } from "src/locale";
import { showObjectSuccess } from "src/notifications";

interface GlobalRateLimitFormValues {
	enabled: boolean;
	rate: number;
	rateUnit: RateLimitUnit;
	burst: number;
	delayMode: RateLimitDelayMode;
	delay: number;
	limitConn: number;
	statusCode: RateLimitStatusCode;
	logLevel: RateLimitLogLevel;
	zoneSizeMb: number;
	whitelistText: string;
}

const parseWhitelistText = (text: string): string[] =>
	text
		.split(/[\n,]+/)
		.map((s) => s.trim())
		.filter(Boolean);

const buildPreviewText = (values: GlobalRateLimitFormValues): string => {
	if (!values.enabled) {
		return "# Global server rate limiting is currently disabled.";
	}
	const lines: string[] = [];
	const whitelist = parseWhitelistText(values.whitelistText);
	if (whitelist.length > 0) {
		lines.push("geo $npm_rl_global_exempt {");
		lines.push("  default 0;");
		for (const entry of whitelist) {
			lines.push(`  ${entry} 1;`);
		}
		lines.push("}");
	}
	const rate = Number(values.rate) || 0;
	const burst = Number(values.burst) || 0;
	const delay = Number(values.delay) || 0;
	const limitConn = Number(values.limitConn) || 0;
	const zoneSize = Number(values.zoneSizeMb) || 10;

	if (rate > 0) {
		lines.push(
			`limit_req_zone $npm_rl_global_key zone=npm_rl_global:${zoneSize}m rate=${rate}${values.rateUnit};`,
		);
		let reqLine = "limit_req zone=npm_rl_global";
		if (burst > 0) {
			reqLine += ` burst=${burst}`;
			if (values.delayMode === "nodelay") {
				reqLine += " nodelay";
			} else if (values.delayMode === "delay" && delay >= 1 && delay < burst) {
				reqLine += ` delay=${delay}`;
			}
		}
		lines.push(`${reqLine};`);
		lines.push(`limit_req_status ${values.statusCode};`);
		lines.push(`limit_req_log_level ${values.logLevel};`);
	}
	if (limitConn > 0) {
		lines.push(`limit_conn_zone $npm_rl_global_key zone=npm_rl_global_conn:${zoneSize}m;`);
		lines.push(`limit_conn npm_rl_global_conn ${limitConn};`);
		lines.push(`limit_conn_status ${values.statusCode};`);
		lines.push(`limit_conn_log_level ${values.logLevel};`);
	}
	return lines.join("\n");
};

export default function RateLimit() {
	const { data, isLoading, error } = useSetting("rate-limit");
	const { mutate: setSetting } = useSetSetting();
	const [errorMsg, setErrorMsg] = useState<ReactNode | null>(null);
	const [isSubmitting, setIsSubmitting] = useState(false);

	const onSubmit = async (values: GlobalRateLimitFormValues, { setSubmitting }: any) => {
		if (isSubmitting) return;

		const rate = Number(values.rate) || 0;
		const burst = Number(values.burst) || 0;
		const delay = Number(values.delay) || 0;
		const limitConn = Number(values.limitConn) || 0;

		if (values.enabled) {
			if (rate <= 0 && limitConn <= 0) {
				setErrorMsg(<T id="rate-limit.validation.need-limit" />);
				setSubmitting(false);
				return;
			}
			if (rate > 0 && values.delayMode === "delay" && (burst <= 1 || delay < 1 || delay >= burst)) {
				setErrorMsg(<T id="rate-limit.validation.delay-range" />);
				setSubmitting(false);
				return;
			}
		}

		setIsSubmitting(true);
		setErrorMsg(null);

		const payload = {
			id: "rate-limit",
			value: values.enabled ? "enabled" : "disabled",
			meta: {
				rate,
				rateUnit: values.rateUnit,
				burst,
				delayMode: values.delayMode,
				delay,
				limitConn,
				statusCode: Number(values.statusCode) as RateLimitStatusCode,
				logLevel: values.logLevel,
				zoneSizeMb: Number(values.zoneSizeMb) || 10,
				whitelist: parseWhitelistText(values.whitelistText),
			},
		};

		setSetting(payload, {
			onError: (err: any) => setErrorMsg(err?.message || "Unknown error"),
			onSuccess: () => {
				showObjectSuccess("setting", "saved");
			},
			onSettled: () => {
				setIsSubmitting(false);
				setSubmitting(false);
			},
		});
	};

	if (!isLoading && error) {
		return (
			<div className="card-body">
				<Alert variant="danger" show>
					{error.message}
				</Alert>
			</div>
		);
	}

	if (isLoading) {
		return (
			<div className="card-body">
				<Loading noLogo />
			</div>
		);
	}

	const meta = data?.meta || {};
	const initialValues: GlobalRateLimitFormValues = {
		enabled: data?.value === "enabled",
		rate: typeof meta.rate === "number" ? meta.rate : 30,
		rateUnit: (meta.rateUnit as RateLimitUnit) || "r/s",
		burst: typeof meta.burst === "number" ? meta.burst : 20,
		delayMode: (meta.delayMode as RateLimitDelayMode) || "nodelay",
		delay: typeof meta.delay === "number" ? meta.delay : 10,
		limitConn: typeof meta.limitConn === "number" ? meta.limitConn : 0,
		statusCode: (meta.statusCode as RateLimitStatusCode) || 429,
		logLevel: (meta.logLevel as RateLimitLogLevel) || "warn",
		zoneSizeMb: typeof meta.zoneSizeMb === "number" ? meta.zoneSizeMb : 10,
		whitelistText: Array.isArray(meta.whitelist) ? meta.whitelist.join("\n") : "",
	};

	return (
		<Formik initialValues={initialValues} onSubmit={onSubmit}>
			{({ values, setFieldValue }) => (
				<Form>
					<div className="card-body">
						<p className="text-secondary mb-3">
							<T id="settings.rate-limit.description" />
						</p>
						<Alert variant="danger" show={!!errorMsg} onClose={() => setErrorMsg(null)} dismissible>
							{errorMsg}
						</Alert>

						<div className="mb-4">
							<label className="form-check form-switch">
								<input
									type="checkbox"
									className="form-check-input"
									checked={values.enabled}
									onChange={(e) => setFieldValue("enabled", e.target.checked)}
								/>
								<span className="form-check-label fw-medium">
									<T id="settings.rate-limit.enabled" />
								</span>
							</label>
						</div>

						<div className="row g-3">
							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-rate">
									<T id="rate-limit.rate" />
								</label>
								<Field
									id="rl-global-rate"
									name="rate"
									type="number"
									min={0}
									max={100000}
									className="form-control"
								/>
								<small className="form-hint">
									<T id="rate-limit.rate-hint" />
								</small>
							</div>
							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-unit">
									<T id="rate-limit.unit" />
								</label>
								<Field id="rl-global-unit" name="rateUnit" as="select" className="form-select">
									<option value="r/s">{intl.formatMessage({ id: "rate-limit.unit.rps" })}</option>
									<option value="r/m">{intl.formatMessage({ id: "rate-limit.unit.rpm" })}</option>
								</Field>
							</div>
							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-burst">
									<T id="rate-limit.burst" />
								</label>
								<Field
									id="rl-global-burst"
									name="burst"
									type="number"
									min={0}
									max={100000}
									className="form-control"
								/>
								<small className="form-hint">
									<T id="rate-limit.burst-hint" />
								</small>
							</div>

							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-delay-mode">
									<T id="rate-limit.delay-mode" />
								</label>
								<Field id="rl-global-delay-mode" name="delayMode" as="select" className="form-select">
									<option value="nodelay">
										{intl.formatMessage({ id: "rate-limit.delay-mode.nodelay" })}
									</option>
									<option value="delay">
										{intl.formatMessage({ id: "rate-limit.delay-mode.delay" })}
									</option>
									<option value="strict">
										{intl.formatMessage({ id: "rate-limit.delay-mode.strict" })}
									</option>
								</Field>
							</div>
							{values.delayMode === "delay" && (
								<div className="col-sm-6 col-md-4">
									<label className="form-label" htmlFor="rl-global-delay">
										<T id="rate-limit.delay" />
									</label>
									<Field
										id="rl-global-delay"
										name="delay"
										type="number"
										min={1}
										max={Math.max(1, (Number(values.burst) || 1) - 1)}
										className="form-control"
									/>
									<small className="form-hint">
										<T id="rate-limit.delay-hint" />
									</small>
								</div>
							)}
							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-conn">
									<T id="rate-limit.limit-conn" />
								</label>
								<Field
									id="rl-global-conn"
									name="limitConn"
									type="number"
									min={0}
									max={100000}
									className="form-control"
								/>
								<small className="form-hint">
									<T id="rate-limit.limit-conn-hint" />
								</small>
							</div>

							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-status">
									<T id="rate-limit.status-code" />
								</label>
								<Field id="rl-global-status" name="statusCode" as="select" className="form-select">
									<option value={429}>429 Too Many Requests</option>
									<option value={503}>503 Service Unavailable</option>
									<option value={403}>403 Forbidden</option>
									<option value={444}>444 No Response</option>
								</Field>
							</div>
							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-loglevel">
									<T id="rate-limit.log-level" />
								</label>
								<Field id="rl-global-loglevel" name="logLevel" as="select" className="form-select">
									<option value="warn">warn</option>
									<option value="notice">notice</option>
									<option value="error">error</option>
									<option value="info">info</option>
								</Field>
							</div>
							<div className="col-sm-6 col-md-4">
								<label className="form-label" htmlFor="rl-global-zonesize">
									<T id="rate-limit.zone-size" />
								</label>
								<Field
									id="rl-global-zonesize"
									name="zoneSizeMb"
									type="number"
									min={1}
									max={100}
									className="form-control"
								/>
							</div>

							<div className="col-12">
								<label className="form-label" htmlFor="rl-global-whitelist">
									<T id="rate-limit.whitelist" />
								</label>
								<Field
									id="rl-global-whitelist"
									name="whitelistText"
									as="textarea"
									rows={3}
									className="form-control font-monospace"
									placeholder={"127.0.0.1\n10.0.0.0/8"}
								/>
								<small className="form-hint">
									<T id="rate-limit.whitelist-hint" />
								</small>
							</div>

							<div className="col-12">
								<div className="form-label">
									<T id="rate-limit.preview" />
								</div>
								<pre
									className="p-3 rounded mb-0 small"
									style={{
										backgroundColor: "var(--tblr-bg-surface-dark)",
										color: "#e2e8f0",
										overflowX: "auto",
									}}
								>
									{buildPreviewText(values)}
								</pre>
							</div>
						</div>
					</div>
					<div className="card-footer bg-transparent mt-auto">
						<div className="btn-list justify-content-end">
							<Button
								type="submit"
								actionType="primary"
								className="ms-auto bg-teal"
								isLoading={isSubmitting}
								disabled={isSubmitting}
							>
								<T id="save" />
							</Button>
						</div>
					</div>
				</Form>
			)}
		</Formik>
	);
}
