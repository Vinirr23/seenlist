export default function DeleteAccountPage() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12 prose">
      <h1>Excluir conta</h1>

      <p>
        A exclusão da conta do SeenList é feita somente dentro do aplicativo e vale
        para todas as contas, gratuitas ou Premium. Ela não pode ser feita pelo site.
      </p>

      <h2>Como excluir</h2>

      <ol>
        <li>Abra o aplicativo SeenList e entre na sua conta.</li>
        <li>
          Vá em <strong>Configurações → Excluir conta</strong>.
        </li>
        <li>Leia os avisos e confirme.</li>
      </ol>

      <h2>O que acontece</h2>

      <ul>
        <li>
          <strong>Conta e dados do SeenList:</strong> sua conta e os dados controlados
          pelo SeenList são excluídos de forma permanente.
        </li>
        <li>
          <strong>Backup no Google Drive:</strong> se você usou o backup, o aplicativo
          tenta remover o arquivo SeenList-backup.zip do seu Google Drive e informa o
          resultado. Se a remoção não puder ser confirmada, o arquivo pode continuar no
          seu Drive e você pode excluí-lo manualmente.
        </li>
        <li>
          <strong>Assinatura Premium:</strong> na App Store, a exclusão da conta não
          cancela a assinatura; cancele nos Ajustes do iPhone. No Google Play, as
          cobranças futuras são interrompidas e o aplicativo informa se isso foi
          confirmado.
        </li>
      </ul>
    </main>
  );
}
