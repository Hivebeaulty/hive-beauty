export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}

// Substitui o padrão "<h1 className='text-2xl font-bold ...'>" + botão
// repetido no topo de cada tela (agenda, clientes, financeiro...).
// flex-wrap: no celular, título + botões que não cabem numa linha quebram
// (botões descem para a linha de baixo) em vez de cortar na direita e
// estourar a largura da página; no PC continua tudo numa linha.
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
      <div className="min-w-0">
        <h1 className="page-title">{title}</h1>
        {description && <p className="mt-1 text-sm text-ink-400">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
