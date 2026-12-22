import { IconDotsVertical, IconEdit, IconFileCode, IconFileText, IconPower, IconTrash } from "@tabler/icons-react";
import {
	createColumnHelper,
	type RowSelectionState,
	type SortingState,
	useTable,
} from "@tanstack/react-table";
import { useMemo, useState } from "react";
import type { BulkSslTarget, ProxyHost } from "src/api/backend";
import {
	AccessListFormatter,
	CertificateFormatter,
	DomainsFormatter,
	EmptyData,
	GravatarFormatter,
	HasPermission,
	TrueFalseFormatter,
} from "src/components";
import { type Features, features } from "src/components/Table/features";
import { TableLayout } from "src/components/Table/TableLayout";
import { intl, T } from "src/locale";
import { ADMIN, MANAGE, PROXY_HOSTS, VIEW } from "src/modules/Permissions";

interface Props {
	data: ProxyHost[];
	isFiltered?: boolean;
	isFetching?: boolean;
	onEdit?: (id: number) => void;
	onDelete?: (id: number) => void;
	onDisableToggle?: (id: number, enabled: boolean) => void;
	onLogs?: (id: number) => void;
	onNginxConfig?: (id: number) => void;
	onNew?: () => void;
	// Bulk SSL: when onSelectionChange is given, every row gets a checkbox. The
	// host type travels with the id - a proxy host #1 and a 404 host #1 are
	// different hosts, and an id alone cannot tell them apart.
	onSelectionChange?: (targets: BulkSslTarget[]) => void;
}
export default function Table({
	data,
	isFetching,
	onEdit,
	onDelete,
	onDisableToggle,
	onLogs,
	onNginxConfig,
	onNew,
	isFiltered,
	onSelectionChange,
}: Props) {
	const selectable = typeof onSelectionChange === "function";
	const columnHelper = createColumnHelper<Features, ProxyHost>();
	const columns = useMemo(
		() => [
			// Bulk-action checkbox column. Built as a display column so the table never
			// relies on a data field for it; the id "select" is what the header and the
			// empty-row colSpan logic look for.
			...(selectable
				? [
						columnHelper.display({
							id: "select",
							enableSorting: false,
							meta: {
								className: "w-1",
							},
							header: ({ table }: any) => (
								<input
									type="checkbox"
									className="form-check-input m-0"
									aria-label={intl.formatMessage({ id: "bulk.select-all" })}
									checked={table.getIsAllPageRowsSelected()}
									ref={(el: HTMLInputElement | null) => {
										if (el) {
											el.indeterminate =
												!table.getIsAllPageRowsSelected() && table.getIsSomePageRowsSelected();
										}
									}}
									onChange={table.getToggleAllPageRowsSelectedHandler()}
								/>
							),
							cell: ({ row }: any) => (
								<input
									type="checkbox"
									className="form-check-input m-0"
									aria-label={intl.formatMessage(
										{ id: "bulk.select-row" },
										{ id: row.original.id },
									)}
									checked={row.getIsSelected()}
									disabled={!row.getCanSelect()}
									onChange={row.getToggleSelectedHandler()}
								/>
							),
						}),
					]
				: []),
			columnHelper.accessor((row: any) => row.owner, {
				id: "owner",
				enableSorting: false,
				cell: (info: any) => {
					const value = info.getValue();
					return <GravatarFormatter url={value ? value.avatar : ""} name={value ? value.name : ""} />;
				},
				meta: {
					className: "w-1",
				},
			}),
			columnHelper.accessor((row: any) => row, {
				id: "domainNames",
				header: intl.formatMessage({ id: "column.source" }),
				sortFn: (a, b) => {
					const aVal = a.original.domainNames?.[0] ?? "";
					const bVal = b.original.domainNames?.[0] ?? "";
					return aVal.localeCompare(bVal);
				},
				cell: (info: any) => {
					const value = info.getValue();
					return <DomainsFormatter domains={value.domainNames} createdOn={value.createdOn} />;
				},
			}),
			columnHelper.accessor((row: any) => row, {
				id: "forwardHost",
				header: intl.formatMessage({ id: "column.destination" }),
				sortFn: (a, b) => {
					const aVal = `${a.original.forwardHost}:${a.original.forwardPort}`;
					const bVal = `${b.original.forwardHost}:${b.original.forwardPort}`;
					return aVal.localeCompare(bVal);
				},
				cell: (info: any) => {
					const value = info.getValue();
					return `${value.forwardScheme}://${value.forwardHost}:${value.forwardPort}`;
				},
			}),
			columnHelper.accessor((row: any) => row.certificate, {
				id: "certificate",
				enableSorting: false,
				header: intl.formatMessage({ id: "column.ssl" }),
				cell: (info: any) => {
					return <CertificateFormatter certificate={info.getValue()} />;
				},
			}),
			columnHelper.accessor((row: any) => row.accessList, {
				id: "accessList",
				enableSorting: false,
				header: intl.formatMessage({ id: "column.access" }),
				cell: (info: any) => {
					return <AccessListFormatter access={info.getValue()} />;
				},
			}),
			columnHelper.accessor((row: any) => row.enabled, {
				id: "enabled",
				header: intl.formatMessage({ id: "column.status" }),
				cell: (info: any) => {
					return <TrueFalseFormatter value={info.getValue()} trueLabel="online" falseLabel="offline" />;
				},
			}),
			columnHelper.display({
				id: "id",
				cell: (info: any) => {
					return (
						<span className="dropdown">
							<button
								type="button"
								className="btn dropdown-toggle btn-action btn-sm px-1"
								data-bs-boundary="viewport"
								data-bs-toggle="dropdown"
							>
								<IconDotsVertical />
							</button>
							<div className="dropdown-menu dropdown-menu-end">
								<span className="dropdown-header">
									<T
										id="object.actions-title"
										tData={{ object: "proxy-host" }}
										data={{ id: info.row.original.id }}
									/>
								</span>
								<a
									className="dropdown-item"
									href="#"
									onClick={(e) => {
										e.preventDefault();
										onEdit?.(info.row.original.id);
									}}
								>
									<IconEdit size={16} />
									<T id="action.edit" />
								</a>
								<HasPermission section={ADMIN} permission={VIEW} hideError>
									<a
										className="dropdown-item"
										href="#"
										onClick={(e) => {
											e.preventDefault();
											onNginxConfig?.(info.row.original.id);
										}}
									>
										<IconFileCode size={16} />
										<T id="action.view-nginx-config" />
									</a>
								</HasPermission>
								<HasPermission section={PROXY_HOSTS} permission={MANAGE} hideError>
									<a
										className="dropdown-item"
										href="#"
										onClick={(e) => {
											e.preventDefault();
											onLogs?.(info.row.original.id);
										}}
									>
										<IconFileText size={16} />
										<T id="action.logs" />
									</a>
									<a
										className="dropdown-item"
										href="#"
										onClick={(e) => {
											e.preventDefault();
											onDisableToggle?.(info.row.original.id, !info.row.original.enabled);
										}}
									>
										<IconPower size={16} />
										<T id={info.row.original.enabled ? "action.disable" : "action.enable"} />
									</a>
									<div className="dropdown-divider" />
									<a
										className="dropdown-item"
										href="#"
										onClick={(e) => {
											e.preventDefault();
											onDelete?.(info.row.original.id);
										}}
									>
										<IconTrash size={16} />
										<T id="action.delete" />
									</a>
								</HasPermission>
							</div>
						</span>
					);
				},
				meta: {
					className: "text-end w-1",
				},
			}),
		],
		[columnHelper, onEdit, onDisableToggle, onDelete, onLogs, onNginxConfig, selectable],
	);

	const [sorting, setSorting] = useState<SortingState>([]);
	const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

	// Rows are identified by their host id, so a selection survives re-sorting and
	// a refetch as long as the host still exists.
	const tableInstance = useTable({
		features,
		columns,
		data,
		state: { sorting, rowSelection },
		onSortingChange: setSorting,
		onRowSelectionChange: (updater) => {
			setRowSelection((previous) => {
				const next = typeof updater === "function" ? updater(previous) : updater;
				// Report ids (not row indexes) upward: the parent cache keys are host ids.
				onSelectionChange?.(
					Object.entries(next)
						.filter(([, selected]) => selected)
						.map(([id]) => Number(id))
						.filter((id) => !Number.isNaN(id))
						.map((id) => ({ hostType: "proxy" as const, hostId: id })),
				);
				return next;
			});
		},
		getRowId: (row: any) => String(row.id),
		meta: {
			isFetching,
		},
		enableSortingRemoval: false,
	});

	return (
		<TableLayout
			tableInstance={tableInstance}
			emptyState={
				<EmptyData
					object="proxy-host"
					objects="proxy-hosts"
					tableInstance={tableInstance}
					onNew={onNew}
					isFiltered={isFiltered}
					color="lime"
					permissionSection={PROXY_HOSTS}
				/>
			}
		/>
	);
}
