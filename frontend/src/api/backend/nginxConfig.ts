import * as api from "./base";
import type { NginxConfigDomainsResponse, NginxConfigHostType, NginxConfigResponse } from "./models";

export async function getNginxConfigDomains(): Promise<NginxConfigDomainsResponse> {
	return await api.get({
		url: "/nginx/configs/domains",
	});
}

export async function getNginxConfigByDomain(domain: string, expandIncludes = false): Promise<NginxConfigResponse> {
	return await api.get({
		url: "/nginx/configs/domain",
		params: {
			domain,
			expandIncludes: expandIncludes ? "true" : "false",
		},
	});
}

export async function getNginxConfigByHost(
	hostType: NginxConfigHostType,
	hostId: number,
	expandIncludes = false,
): Promise<NginxConfigResponse> {
	return await api.get({
		url: `/nginx/configs/host/${hostType}/${hostId}`,
		params: {
			expandIncludes: expandIncludes ? "true" : "false",
		},
	});
}
