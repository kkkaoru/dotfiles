import { defineFacet } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useEffect, useState } from "react";
import styles from "./theme.module.css";

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  const text = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return <TitleBarItem><span title="Clock" style={{ fontVariantNumeric: "tabular-nums", fontSize: "0.85em", opacity: 0.85 }}>{text}</span></TitleBarItem>;
}

function CustomHold() {
  return <><div className={styles.hidden} /><Clock /></>;
}

export default defineFacet((_host, self) => {
  pageHold(self, CustomHold);
});
