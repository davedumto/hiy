import { defineRailway, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const relayVolume = volume("relay-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "us-west2", sizeMB: 5000 });
  const relay = service("relay", {
    // Railway calls this URL after a start; the deploy is only live once it answers 200.
    healthcheck: "/health",
    healthcheckTimeout: 60,
    replicas: { "us-west2": 1 },
    volumeMounts: { "/data": relayVolume },
  });

  return project("hiy-relay", {
    variables: { managed: false },
    resources: [relay, relayVolume],
  });
});
