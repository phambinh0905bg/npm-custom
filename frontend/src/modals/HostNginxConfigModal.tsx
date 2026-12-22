import EasyModal, { type InnerModalProps } from "ez-modal-react";
import { useState } from "react";
import Modal from "react-bootstrap/Modal";
import type { NginxConfigHostType } from "src/api/backend";
import { Button } from "src/components";
import { useNginxConfigByHost } from "src/hooks";
import { T } from "src/locale";
import NginxConfigPanel from "src/pages/NginxConfig/NginxConfigPanel";

const showHostNginxConfigModal = (hostType: NginxConfigHostType, hostId: number) => {
	EasyModal.show(HostNginxConfigModal, { hostType, hostId });
};

interface Props extends InnerModalProps {
	hostType: NginxConfigHostType;
	hostId: number;
}

const HostNginxConfigModal = EasyModal.create(({ hostType, hostId, visible, remove }: Props) => {
	const [expandIncludes, setExpandIncludes] = useState(false);
	const { data, isLoading, isFetching, error, refetch } = useNginxConfigByHost(hostType, hostId, expandIncludes);

	return (
		<Modal show={visible} onHide={remove} size="xl" scrollable>
			<Modal.Header closeButton>
				<Modal.Title className="d-flex align-items-center gap-2">
					<T id="action.view-nginx-config" />
					{data?.domain && <span className="text-secondary small font-monospace">({data.domain})</span>}
				</Modal.Title>
			</Modal.Header>
			<Modal.Body>
				<NginxConfigPanel
					data={data}
					isLoading={isLoading}
					isFetching={isFetching}
					error={error}
					expandIncludes={expandIncludes}
					onExpandIncludesChange={setExpandIncludes}
					onRefresh={() => refetch()}
					maxHeight="58vh"
				/>
			</Modal.Body>
			<Modal.Footer>
				{data?.domain && (
					<a
						href={`/nginx/configs?domain=${encodeURIComponent(data.domain)}`}
						className="btn btn-outline-primary me-auto"
					>
						<T id="nginx-config.open-full-page" />
					</a>
				)}
				<Button data-bs-dismiss="modal" onClick={remove}>
					<T id="action.close" />
				</Button>
			</Modal.Footer>
		</Modal>
	);
});

export { showHostNginxConfigModal };
