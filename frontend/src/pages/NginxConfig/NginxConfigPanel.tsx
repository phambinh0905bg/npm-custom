import { IconCheck, IconCopy, IconDownload, IconRefresh } from "@tabler/icons-react";
import CodeEditor from "@uiw/react-textarea-code-editor";
import { useMemo, useState } from "react";
import { Alert } from "react-bootstrap";
import type { NginxConfigResponse } from "src/api/backend";
import { Loading } from "src/components";
import { intl, T } from "src/locale";

interface Props {
	data?: NginxConfigResponse;
	isLoading: boolean;
	isFetching?: boolean;
	error?: Error | null;
	expandIncludes: boolean;
	onExpandIncludesChange: (value: boolean) => void;
	onRefresh?: () => void;
	maxHeight?: string;
}

const SOURCE_BADGE: Record<NginxConfigResponse["source"], string> = {
	active: "bg-green-lt",
	error: "bg-red-lt",
	preview: "bg-yellow-lt",
	missing: "bg-secondary-lt",
};

export default function NginxConfigPanel({
	data,
	isLoading,
	isFetching,
	error,
	expandIncludes,
	onExpandIncludesChange,
	onRefresh,
	maxHeight = "62vh",
}: Props) {
	const [activeTab, setActiveTab] = useState<string>("combined");
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const currentKey = `${data?.domain || ""}:${activeTab}:${expandIncludes}`;
	const copied = copiedKey === currentKey;

	const activeContent = useMemo(() => {
		if (!data) return "";
		if (activeTab === "combined") {
			return data.combinedConfig || "";
		}
		const section = data.sections.find((s) => s.id === activeTab);
		return section?.content || "";
	}, [data, activeTab]);

	const activePath = useMemo(() => {
		if (!data) return "";
		if (activeTab === "combined") {
			return data.configPath;
		}
		return data.sections.find((s) => s.id === activeTab)?.path || "";
	}, [data, activeTab]);

	const handleCopy = async () => {
		if (!activeContent) return;
		try {
			await navigator.clipboard.writeText(activeContent);
			setCopiedKey(currentKey);
			setTimeout(() => setCopiedKey((prev) => (prev === currentKey ? null : prev)), 1800);
		} catch {
			// ignore clipboard permission errors
		}
	};

	const handleDownload = () => {
		if (!data || !activeContent) return;
		const safeName = `${data.domain.replace(/[^a-z0-9.-]/gi, "_")}-${activeTab}.conf`;
		const blob = new Blob([activeContent], { type: "text/plain;charset=utf-8" });
		const url = window.URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = safeName;
		a.click();
		window.URL.revokeObjectURL(url);
	};

	if (error) {
		return <Alert variant="danger">{error.message}</Alert>;
	}

	if (isLoading && !data) {
		return <Loading noLogo />;
	}

	if (!data) {
		return null;
	}

	const tabs: { id: string; labelId: string; exists: boolean }[] = [
		{ id: "combined", labelId: "nginx-config.tab.combined", exists: Boolean(data.combinedConfig) },
		...data.sections.map((sec) => ({
			id: sec.id,
			labelId: `nginx-config.tab.${sec.id}`,
			exists: sec.exists || Boolean(sec.content),
		})),
	];

	return (
		<div>
			<div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
				<div className="d-flex flex-wrap align-items-center gap-2">
					<span className={`badge ${SOURCE_BADGE[data.source]}`}>
						<T id={`nginx-config.source.${data.source}`} />
					</span>
					{data.domainNames.length > 1 && (
						<span className="text-secondary small">
							<T id="nginx-config.shared-domains" />{" "}
							<span className="font-monospace">{data.domainNames.join(", ")}</span>
						</span>
					)}
				</div>

				<div className="d-flex flex-wrap align-items-center gap-2">
					<label
						className="form-check form-switch m-0 d-flex align-items-center gap-2"
						title={intl.formatMessage({ id: "nginx-config.expand-includes-hint" })}
					>
						<input
							type="checkbox"
							className="form-check-input m-0"
							checked={expandIncludes}
							onChange={(e) => onExpandIncludesChange(e.target.checked)}
						/>
						<span className="form-check-label small">
							<T id="nginx-config.expand-includes" />
						</span>
					</label>

					{onRefresh && (
						<button
							type="button"
							className="btn btn-sm btn-outline-secondary"
							onClick={onRefresh}
							disabled={isFetching}
						>
							<IconRefresh size={15} className="me-1" />
							<T id="action.refresh" />
						</button>
					)}

					<button
						type="button"
						className="btn btn-sm btn-outline-secondary"
						onClick={handleCopy}
						disabled={!activeContent}
					>
						{copied ? <IconCheck size={15} className="me-1 text-green" /> : <IconCopy size={15} className="me-1" />}
						<T id={copied ? "action.copied" : "action.copy"} />
					</button>

					<button
						type="button"
						className="btn btn-sm btn-outline-secondary"
						onClick={handleDownload}
						disabled={!activeContent}
					>
						<IconDownload size={15} className="me-1" />
						<T id="action.download" />
					</button>
				</div>
			</div>

			{data.nginxErr && (
				<Alert variant="danger" className="mb-3">
					<pre className="mb-0 small" style={{ whiteSpace: "pre-wrap" }}>
						{data.nginxErr}
					</pre>
				</Alert>
			)}

			<ul className="nav nav-tabs mb-2">
				{tabs.map((tab) => (
					<li className="nav-item" key={tab.id}>
						<a
							href={`#cfg-${tab.id}`}
							className={`nav-link py-2 ${activeTab === tab.id ? "active" : ""}`}
							onClick={(e) => {
								e.preventDefault();
								setActiveTab(tab.id);
							}}
						>
							<T id={tab.labelId} />
							{!tab.exists && <span className="badge bg-secondary-lt ms-1">—</span>}
						</a>
					</li>
				))}
			</ul>

			{activePath && <div className="text-secondary small font-monospace mb-2">{activePath}</div>}

			{activeContent ? (
				<div style={{ maxHeight, overflow: "auto", borderRadius: "0.3rem" }}>
					<CodeEditor
						language="nginx"
						padding={14}
						data-color-mode="dark"
						indentWidth={2}
						style={{
							fontFamily:
								"ui-monospace,SFMono-Regular,SF Mono,Consolas,Liberation Mono,Menlo,monospace",
							borderRadius: "0.3rem",
							backgroundColor: "var(--tblr-bg-surface-dark)",
							fontSize: "12px",
						}}
						readOnly
						value={activeContent}
					/>
				</div>
			) : (
				<div className="alert alert-secondary mb-0">
					<T id="nginx-config.empty-section" />
				</div>
			)}
		</div>
	);
}
