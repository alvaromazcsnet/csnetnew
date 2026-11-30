/**
 * On AWS, secrets aren't put in environment variables (anyone who can read the function's settings could see them).
 * Instead the environment names the secret, and the value is read from AWS Secrets Manager at startup:
 *
 *   DATABASE_SECRET_ARN      RDS-managed secret {"username","password"}; combined with DATABASE_HOST/PORT/NAME
 *   ENTRA_CLIENT_SECRET_ARN  plain-text secret holding the Microsoft app's client secret
 *
 * Locally none of these are set and nothing is fetched.
 */
export async function resolveSecrets(env: Record<string, string | undefined>): Promise<Record<string, string | undefined>> {
  const resolved = { ...env };
  if (!env.DATABASE_SECRET_ARN && !env.ENTRA_CLIENT_SECRET_ARN) return resolved;

  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const client = new SecretsManagerClient({});
  const read = async (arn: string) => {
    const result = await client.send(new GetSecretValueCommand({ SecretId: arn }));
    if (!result.SecretString) throw new Error(`Secret ${arn} has no value.`);
    return result.SecretString;
  };

  if (env.DATABASE_SECRET_ARN) {
    const { username, password } = JSON.parse(await read(env.DATABASE_SECRET_ARN)) as { username: string; password: string };
    const host = required(env, 'DATABASE_HOST');
    const name = required(env, 'DATABASE_NAME');
    const port = env.DATABASE_PORT ?? '5432';
    // verify-full: encrypted, and the server's certificate must be valid for this host (RDS CA via NODE_EXTRA_CA_CERTS).
    resolved.DATABASE_URL = `postgres://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(name)}?sslmode=verify-full`;
  }
  if (env.ENTRA_CLIENT_SECRET_ARN) {
    resolved.ENTRA_CLIENT_SECRET = (await read(env.ENTRA_CLIENT_SECRET_ARN)).trim();
  }
  return resolved;
}

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required when DATABASE_SECRET_ARN is set.`);
  return value;
}
