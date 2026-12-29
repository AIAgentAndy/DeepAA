import type {DirectoryAgent} from "@/lib/agent-directory";
import styles from "./proxy-management/agent-access.module.css";
/** 已验证的本地头像或内置图标；没有图标时显示名称的首个 Unicode 字符。 */
export function AgentIdentityIcon({entry}: {entry: Pick<DirectoryAgent, "icon" | "label">}) {
  return entry.icon ? (
    <img alt="" className={styles.avatar} src={entry.icon} />
  ) : (
    <b className={styles.avatar + " " + styles.fallback} aria-hidden="true">
      {Array.from(entry.label.trim())[0]?.toUpperCase() || "A"}
    </b>
  );
}
