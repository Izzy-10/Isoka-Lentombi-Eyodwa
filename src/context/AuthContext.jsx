import { createContext, useContext, useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "../services/firebase.js";
import { getLocalChatFixtureUser } from "../services/chat-fixture.js";

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fixtureUser = getLocalChatFixtureUser();
    if (fixtureUser) {
      setUser(fixtureUser);
      setLoading(false);
      return undefined;
    }
    return onAuthStateChanged(auth, (u) => { setUser(u); setLoading(false); });
  }, []);

  return <AuthContext.Provider value={{ user, loading }}>{children}</AuthContext.Provider>;
}
