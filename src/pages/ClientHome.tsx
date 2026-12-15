import { useAuth } from "@/contexts/AuthContext";
import ClientHomeContent from "./cliente/home/ClientHomeContent";
import { useUserRouting } from "@/hooks/useUserRouting";
import ResellerHome from "./revendedor/ResellerHome";

const ClientHome = () => {
  // A vitrine pública não espera auth/roteamento: com o banco fora, essas
  // confirmações podem demorar e antes deixavam /cliente em branco. Se o
  // roteamento confirmar revendedor depois, a troca acontece em seguida.
  return <ClientHomeSwitch />;
};

const ClientHomeSwitch = () => {
  const { user } = useAuth();
  const { isReseller } = useUserRouting();
  if (user && isReseller) return <ResellerHome />;
  return <ClientHomeContent />;
};

export default ClientHome;
