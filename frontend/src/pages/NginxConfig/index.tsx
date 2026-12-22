import { HasPermission } from "src/components";
import { ADMIN, VIEW } from "src/modules/Permissions";
import NginxConfigViewer from "./NginxConfigViewer";

const NginxConfig = () => {
	return (
		<HasPermission section={ADMIN} permission={VIEW} pageLoading>
			<NginxConfigViewer />
		</HasPermission>
	);
};

export default NginxConfig;
