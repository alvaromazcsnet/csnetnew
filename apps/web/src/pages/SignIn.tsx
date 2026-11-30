export function SignIn() {
  return (
    <div className="signin">
      <div className="signin-card">
        <div className="signin-line" aria-hidden="true" />
        <h1>Set up client organisations in CSnet 2.0</h1>
        <p className="muted">
          For CSnet staff. Every change is shown to you before it's saved, and every change is recorded, whether you make it here or through an AI assistant.
        </p>
        <a className="btn btn-primary" href="/api/auth/start" style={{ justifySelf: 'start' }}>
          Sign in
        </a>
      </div>
    </div>
  );
}
