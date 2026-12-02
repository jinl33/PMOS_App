import { strings, DEFAULT_LOCALE } from "@/lib/i18n/strings";
import LoginForm from "./LoginForm";

export default function LoginPage() {
  const t = strings[DEFAULT_LOCALE];
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6">
      <h1 className="text-xl text-[#242826]">{t.login.title}</h1>
      <LoginForm />
    </main>
  );
}
