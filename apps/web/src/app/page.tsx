"use client";

import { User } from "@virallens/shared";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Workspace } from "@/components/Workspace";
import { api } from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    api
      .me()
      .then((res) => {
        setUser(res.user);
        setChecking(false);
      })
      .catch(() => {
        router.replace("/login");
      });
  }, [router]);

  if (checking || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Verifying private session...
      </div>
    );
  }

  return <Workspace initialUser={user} />;
}
