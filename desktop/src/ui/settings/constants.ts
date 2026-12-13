// Settings destinations keep navigation and labelled content in one stable order.
export const SETTINGS_DESTINATIONS = [
  { id: "account", label: "Account", icon: "user" },
  { id: "trust", label: "Project trust", icon: "shield" },
  { id: "preferences", label: "Preferences", icon: "gear" },
  { id: "devices", label: "Devices", icon: "phone" },
  { id: "teams", label: "Teams", icon: "users" },
  { id: "updates", label: "Updates", icon: "rotate-cw" },
] as const;
