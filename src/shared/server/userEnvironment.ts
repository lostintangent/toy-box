// The environment the user's processes run in, such as agents, their wake commands and the terminal's
// shell: the server's own, including what it adds for them such as DISPLAY, without the variables that
// describe the server's own process.

const SERVER_VARIABLES = [
  // The server's build mode, set by the CLI and by Vite. `production` makes npm skip devDependencies.
  "NODE_ENV",
  // The server's own address, set by the CLI for Nitro.
  "NITRO_PORT",
  "NITRO_HOST",
  // The terminal that launched the server. zsh restores that tab's session and history from them,
  // and programs assume its capabilities.
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_SESSION_ID",
];

export function userEnvironment(): Record<string, string | undefined> {
  const environment = { ...process.env };
  for (const name of SERVER_VARIABLES) delete environment[name];
  return environment;
}
