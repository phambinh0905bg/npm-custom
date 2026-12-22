import { useQuery } from "@tanstack/react-query";
import {
	getNginxConfigByDomain,
	getNginxConfigByHost,
	getNginxConfigDomains,
	type NginxConfigDomainsResponse,
	type NginxConfigHostType,
	type NginxConfigResponse,
} from "src/api/backend";

export const useNginxConfigDomains = (options = {}) => {
	return useQuery<NginxConfigDomainsResponse, Error>({
		queryKey: ["nginx-config-domains"],
		queryFn: () => getNginxConfigDomains(),
		staleTime: 15 * 1000,
		...options,
	});
};

export const useNginxConfigByDomain = (domain: string | null | undefined, expandIncludes = false, options = {}) => {
	return useQuery<NginxConfigResponse, Error>({
		queryKey: ["nginx-config-domain", domain, expandIncludes],
		queryFn: () => getNginxConfigByDomain(domain as string, expandIncludes),
		enabled: Boolean(domain),
		staleTime: 10 * 1000,
		...options,
	});
};

export const useNginxConfigByHost = (
	hostType: NginxConfigHostType | null | undefined,
	hostId: number | null | undefined,
	expandIncludes = false,
	options = {},
) => {
	return useQuery<NginxConfigResponse, Error>({
		queryKey: ["nginx-config-host", hostType, hostId, expandIncludes],
		queryFn: () => getNginxConfigByHost(hostType as NginxConfigHostType, hostId as number, expandIncludes),
		enabled: Boolean(hostType && hostId),
		staleTime: 10 * 1000,
		...options,
	});
};
