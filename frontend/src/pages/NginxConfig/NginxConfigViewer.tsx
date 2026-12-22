import { useEffect, useMemo, useState } from "react";
import { Alert } from "react-bootstrap";
import { useSearchParams } from "react-router-dom";
import type { NginxConfigDomainItem, NginxConfigHostType } from "src/api/backend";
import { Loading } from "src/components";
import { useNginxConfigByDomain, useNginxConfigDomains } from "src/hooks";
import { intl, T } from "src/locale";
import NginxConfigPanel from "./NginxConfigPanel";

const HOST_GROUPS: { type: NginxConfigHostType; labelId: string }[] = [
	{ type: "proxy", labelId: "proxy-hosts" },
	{ type: "redirection", labelId: "redirection-hosts" },
	{ type: "dead", labelId: "dead-hosts" },
];

export default function NginxConfigViewer() {
	const [searchParams, setSearchParams] = useSearchParams();
	const domainsQuery = useNginxConfigDomains();
	const domains = domainsQuery.data?.domains || [];

	const initialParamDomain = searchParams.get("domain") || "";
	const [selectedDomain, setSelectedDomain] = useState<string>(initialParamDomain);
	const [filter, setFilter] = useState("");
	const [expandIncludes, setExpandIncludes] = useState(false);

	// Auto-select the first available domain once the domain list loads
	useEffect(() => {
		if (!domains.length) return;
		if (selectedDomain && domains.some((d) => d.domain === selectedDomain)) {
			return;
		}
		if (initialParamDomain && domains.some((d) => d.domain === initialParamDomain)) {
			setSelectedDomain(initialParamDomain);
			return;
		}
		setSelectedDomain(domains[0].domain);
	}, [domains, selectedDomain, initialParamDomain]);

	const filteredDomains = useMemo(() => {
		const term = filter.trim().toLowerCase();
		if (!term) return domains;
		return domains.filter((d) => d.domain.toLowerCase().includes(term));
	}, [domains, filter]);

	const groupedDomains = useMemo(() => {
		return HOST_GROUPS.map(({ type, labelId }) => ({
			type,
			labelId,
			items: filteredDomains.filter((d) => d.hostType === type),
		})).filter((g) => g.items.length > 0);
	}, [filteredDomains]);

	const configQuery = useNginxConfigByDomain(selectedDomain || null, expandIncludes);

	const handleSelectDomain = (domain: string) => {
		setSelectedDomain(domain);
		if (domain) {
			setSearchParams({ domain }, { replace: true });
		}
	};

	const formatOptionLabel = (item: NginxConfigDomainItem): string => {
		const tags: string[] = [];
		if (!item.enabled) {
			tags.push("disabled");
		} else if (!item.online) {
			tags.push("offline");
		}
		if (item.rateLimitMode === "custom") {
			tags.push("custom RL");
		} else if (item.rateLimitMode === "off") {
			tags.push("RL off");
		}
		return tags.length ? `${item.domain} (${tags.join(", ")})` : item.domain;
	};

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-azure" />
			<div className="card-header">
				<div className="row w-full g-2 align-items-center">
					<div className="col-auto">
						<h2 className="mt-1 mb-0">
							<T id="nginx-config.title" />
						</h2>
					</div>
					{domains.length > 0 && (
						<>
							<div className="col-auto ms-auto">
								<input
									type="search"
									className="form-control form-control-sm"
									placeholder={intl.formatMessage({ id: "nginx-config.select-domain" })}
									value={filter}
									onChange={(e) => setFilter(e.target.value)}
								/>
							</div>
							<div className="col-auto">
								<select
									className="form-select form-select-sm"
									value={selectedDomain}
									onChange={(e) => handleSelectDomain(e.target.value)}
								>
									{groupedDomains.map((group) => (
										<optgroup key={group.type} label={intl.formatMessage({ id: group.labelId })}>
											{group.items.map((item) => (
												<option key={item.domain} value={item.domain}>
													{formatOptionLabel(item)}
												</option>
											))}
										</optgroup>
									))}
								</select>
							</div>
						</>
					)}
				</div>
			</div>
			<div className="card-body">
				{domainsQuery.isError && (
					<Alert variant="danger">{domainsQuery.error?.message || "Unknown error"}</Alert>
				)}
				{domainsQuery.isLoading ? (
					<Loading noLogo />
				) : domains.length === 0 ? (
					<div className="alert alert-info mb-0">
						<T id="nginx-config.no-domains" />
					</div>
				) : (
					<NginxConfigPanel
						data={configQuery.data}
						isLoading={configQuery.isLoading}
						isFetching={configQuery.isFetching}
						error={configQuery.error}
						expandIncludes={expandIncludes}
						onExpandIncludesChange={setExpandIncludes}
						onRefresh={() => {
							domainsQuery.refetch();
							configQuery.refetch();
						}}
						maxHeight="66vh"
					/>
				)}
			</div>
		</div>
	);
}
