// Texto que a profissional cola no Muse dela para conectar a Sócia.
// A chave NUNCA vai neste texto: ela é colada só no cartão seguro de conexão
// que o Muse apresenta. Sem isso, o Muse procura página de login do site
// (404) em vez de conectar pela API — foi o que aconteceu com a Dienefa.
export const CLAUDE_INSTRUCAO_CONEXAO = `Quero conectar você à Sócia, meu aplicativo de agenda e assistente do meu negócio de beleza. Não é login no site: a conexão é pela API da Sócia, com uma chave que eu já gerei no aplicativo.

Endereço da API: https://sou-socia.vercel.app/api/claude
Autenticação: chave de API no cabeçalho Authorization: Bearer.
Fazendo um GET nesse endereço você lê a descrição oficial do serviço, das ações disponíveis e dos limites — siga ela.

Me manda o cartão seguro para eu colar a chave. Depois de conectar, confirma comigo testando: "quais são meus agendamentos dessa semana?"`;
