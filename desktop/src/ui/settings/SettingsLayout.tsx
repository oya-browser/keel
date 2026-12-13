// Jump navigation keeps every settings control and its in-progress work mounted in one page.
import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "../icons";
import { SETTINGS_DESTINATIONS } from "./constants";
import { takeWanted, type Destination } from "./open";

interface Props { account: ReactNode; trust: ReactNode; preferences: ReactNode; devices: ReactNode; teams: ReactNode; agents: ReactNode; updates: ReactNode }

/** Focus labelled destinations without replacing controls, losing drafts, or stopping login streams. */
export function SettingsLayout({ account, trust, preferences, devices, teams, agents, updates }: Props) {
  const [selected, setSelected] = useState<Destination>("account");
  function jump(id: Destination) {
    setSelected(id);
    const heading = document.getElementById(`settings-${id}`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }
  // A button elsewhere may have opened Settings for one section (`openSettings`): land on it.
  useEffect(() => {
    const at = takeWanted();
    if (at) jump(at);
  }, []);
  return <div className="settings-workspace">
    <nav className="settings-navigation" aria-label="Settings sections">
      <span className="settings-nav-caption">In this window</span>
      {SETTINGS_DESTINATIONS.map(({ id, label, icon }) => <a key={id} href={`#settings-${id}`} aria-current={selected === id ? "location" : undefined} onClick={(event) => { event.preventDefault(); jump(id); }}><Icon name={icon} size={16} />{label}</a>)}
      <p>Project trust stays with this project. Preferences apply on this device.</p>
    </nav>
    <div className="settings-body settings-content">
      <section className="settings-group" aria-labelledby="settings-account">
        <GroupHeading id="account" title="Account" detail="Your Oya Factory account, signed in with GitHub, and the coding agents your lanes run." />{account}{agents}
      </section>
      <div className="settings-group settings-project-group">{trust}</div>
      <section className="settings-group" aria-labelledby="settings-preferences">
        <GroupHeading id="preferences" title="Preferences" detail="Make Oya Factory feel like your workspace." />{preferences}
      </section>
      <section className="settings-group" aria-labelledby="settings-devices">
        <GroupHeading id="devices" title="Devices" detail="Use Oya Factory from your phone. One pairing covers every open project." />{devices}
      </section>
      <section className="settings-group" aria-labelledby="settings-teams">
        <GroupHeading id="teams" title="Teams" detail="Repositories whose pull requests must be made in Oya Factory." />{teams}
      </section>
      <section className="settings-group" aria-labelledby="settings-updates">
        <GroupHeading id="updates" title="Updates" detail="The version you’re running. Oya Factory is free and open source (MIT)." />{updates}
      </section>
    </div>
  </div>;
}

/** Stable focus targets make the jump rail usable with keyboards and assistive technology. */
function GroupHeading({ id, title, detail }: { id: Destination; title: string; detail: string }) {
  return <header className="settings-group-heading"><h2 id={`settings-${id}`} tabIndex={-1}>{title}</h2><p>{detail}</p></header>;
}
