// Protege rotas autenticadas e mantém a sessão do Supabase sincronizada
// entre requisições (necessário com @supabase/ssr no App Router).
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { nextParamFor } from "@/lib/hive/next-path";

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet: { name: string; value: string; options: CookieOptions }[]) => {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // getClaims() confere a assinatura do token na própria borda, com as chaves
  // públicas do projeto em cache, sem ir ao servidor de login a cada tela (o
  // getUser() fazia uma ida e volta até o Supabase em cada navegação). Se o
  // projeto ainda assinar com a chave antiga (HS256), o próprio getClaims cai no
  // getUser(), igual a antes. Também renova a sessão vencida e grava os cookies.
  // A segurança dos dados continua no banco (RLS); aqui só se decide o redirect.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims?.sub ? data.claims : null;

  const isAuthRoute = request.nextUrl.pathname.startsWith("/login") ||
    request.nextUrl.pathname.startsWith("/cadastro") ||
    // recuperação de senha: quem esqueceu a senha não está logada
    request.nextUrl.pathname.startsWith("/esqueci-senha") ||
    request.nextUrl.pathname.startsWith("/redefinir-senha");

  // Agendamento online (Onda 1): página pública do estúdio, sem login — a
  // cliente agenda sozinha. A RPC get_public_studio só devolve dados quando
  // o agendamento online está ligado no negócio.
  // /claude: página pública de instruções da integração Sócia + Muse. Precisa
  // abrir sem login para o Muse da profissional (e ela) acharem o caminho
  // certo de conexão — sem isso, o assistente procura login e dá 404.
  const isPublicRoute =
    request.nextUrl.pathname.startsWith("/agendar") ||
    request.nextUrl.pathname === "/claude";

  if (!user && !isAuthRoute && !isPublicRoute) {
    // Lembra a página pedida (ex.: /admin) para voltar a ela depois do login.
    const login = new URL("/login", request.url);
    const next = nextParamFor(request.nextUrl.pathname, request.nextUrl.search);
    if (next) login.searchParams.set("next", next);
    return NextResponse.redirect(login);
  }

  return response;
}

// O middleware NÃO pode rodar em arquivos estáticos de /public: um visitante
// deslogado (login/cadastro) pediria /logo-lockup.png, receberia um redirect para
// /login (HTML) e o <Image> do Next exibiria imagem quebrada. O otimizador
// /_next/image também busca o arquivo de origem sem cookies de sessão, então o
// mesmo redirect o quebrava. Manifest e ícones de PWA/favicon sofriam igual.
// O service worker (/sw.js, avisos antes do atendimento) também: o navegador o busca
// para registrar e para checar atualização, e um redirect para /login o invalidaria.
// Rotas de página (sem extensão) continuam protegidas normalmente.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|api|favicon.ico|sw\\.js|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|json|txt|xml|webmanifest|pdf|woff2)$).*)",
  ],
};
