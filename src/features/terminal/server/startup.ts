import { terminalHost } from "./host";

/** Live shells would keep the server running, so they close with it. */
export default function startTerminal() {
  return () => terminalHost.dispose();
}
