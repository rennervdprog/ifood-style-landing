import { Route, Navigate } from "react-router-dom";
import { RouteMeta } from "@/routes/meta";
import { ROUTES } from "@/routes/manifest";
import {
  AuthPage,
  PartnerLogin,
  PartnerOnboarding,
  CadastroLojista,
  CadastroMotoboyLoja,
  ConviteRede,
} from "@/routes/lazyPages";

export const authRoutes = (
  <>
    <Route path="/auth" element={<AuthPage />} />
    <Route path="/portal-parceiro" element={<PartnerLogin />} />
    <Route path="/parceiro" element={<PartnerOnboarding />} />
    <Route path="/parceiro/login" element={<Navigate to="/portal-parceiro" replace />} />
    <Route path="/cadastro-entregador" element={<Navigate to="/cadastro-motoboy-loja" replace />} />
    <Route path="/cadastro-lojista" element={<><RouteMeta path={ROUTES.lojista.cadastroLojista} /><CadastroLojista /></>} />
    <Route path="/cadastro-motoboy-loja" element={<CadastroMotoboyLoja />} />
    {/* /convite-rede/:code — aceite do convite de gerente de subloja (Fase 2) */}
    <Route path="/convite-rede/:code" element={<ConviteRede />} />
  </>
);
