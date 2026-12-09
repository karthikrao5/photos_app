import { ChangePasswordForm, SignOutButton } from '@/components/auth-forms';
import { getAuthConfig } from '@/lib/auth';

export default async function SettingsPage() {
  const config = await getAuthConfig();
  return (
    <main className="narrow">
      <h1>Settings</h1>

      {config.method.type === 'password' && (
        <section>
          <h2>Password</h2>
          <ChangePasswordForm />
        </section>
      )}

      <section>
        <h2>Devices</h2>
        <p className="muted">Sign out everywhere, including this browser.</p>
        <SignOutButton everywhere />
      </section>
    </main>
  );
}
