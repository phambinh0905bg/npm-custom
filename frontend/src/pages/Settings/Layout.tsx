import { useState } from "react";
import { T } from "src/locale";
import DefaultSite from "./DefaultSite";
import RateLimit from "./RateLimit";

type SettingsTab = "default-site" | "rate-limit";

export default function Layout() {
	// Taken from https://preview.tabler.io/settings.html
	// Refer to that when updating this content
	const [activeTab, setActiveTab] = useState<SettingsTab>("default-site");

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-teal" />
			<div className="card-table">
				<div className="card-header">
					<div className="row w-full">
						<h2 className="mt-1 mb-0">
							<T id="settings" />
						</h2>
					</div>
				</div>
				<div className="row g-0">
					<div className="col-12 col-md-3 border-end">
						<div className="card-body mt-0 pt-0">
							<div className="list-group list-group-transparent">
								<a
									href="#default-site"
									className={`list-group-item list-group-item-action d-flex align-items-center ${activeTab === "default-site" ? "active" : ""}`}
									onClick={(e) => {
										e.preventDefault();
										setActiveTab("default-site");
									}}
								>
									<T id="settings.default-site" />
								</a>
								<a
									href="#rate-limit"
									className={`list-group-item list-group-item-action d-flex align-items-center ${activeTab === "rate-limit" ? "active" : ""}`}
									onClick={(e) => {
										e.preventDefault();
										setActiveTab("rate-limit");
									}}
								>
									<T id="settings.rate-limit" />
								</a>
							</div>
						</div>
					</div>
					<div className="col-12 col-md-9 d-flex flex-column">
						{activeTab === "default-site" ? <DefaultSite /> : <RateLimit />}
					</div>
				</div>
			</div>
		</div>
	);
}
