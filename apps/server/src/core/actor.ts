/**
 * Who is doing something: a signed-in CSnet staff member, through a particular app (an MCP client, or the web UI).
 */
export type Actor = {
  staffId: string;
  subject: string;
  email: string;
  displayName: string;
  /** The OAuth client the request came through, for example the client id Claude registered. */
  clientId: string;
};
