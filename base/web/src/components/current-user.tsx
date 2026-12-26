'use client';

import { createContext, type ReactNode, useContext, useState } from 'react';
import { DEMO_USER_COOKIE, DEMO_USERS, type DemoUserId, parseDemoUser } from '@/lib/demo-users';

const CurrentUserContext = createContext<{
  userId: DemoUserId;
  selectUser: (id: DemoUserId) => void;
} | null>(null);

export function CurrentUserProvider({
  initialUserId,
  children,
}: {
  initialUserId: DemoUserId;
  children: ReactNode;
}) {
  const [userId, setUserId] = useState(initialUserId);
  const selectUser = (id: DemoUserId) => {
    document.cookie = `${DEMO_USER_COOKIE}=${id}; path=/; max-age=31536000; samesite=lax`;
    setUserId(id);
  };
  return <CurrentUserContext value={{ userId, selectUser }}>{children}</CurrentUserContext>;
}

export function useCurrentUser() {
  const value = useContext(CurrentUserContext);
  if (!value) throw new Error('useCurrentUser needs CurrentUserProvider');
  return value;
}

export function UserSwitcher() {
  const { userId, selectUser } = useCurrentUser();
  return (
    <label className="switcher">
      <span>Пользователь</span>
      <select value={userId} onChange={(event) => selectUser(parseDemoUser(event.target.value))}>
        {DEMO_USERS.map((user) => (
          <option key={user.id} value={user.id}>
            {user.label}
          </option>
        ))}
      </select>
    </label>
  );
}
