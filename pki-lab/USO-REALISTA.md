# Teste realista: quem usa os certificados sente a migração?

O backup/restore funcionar não basta. A pergunta que importa no dia da migração é: **o que para de funcionar para quem usa certificado, por quanto tempo e por quê?**

Para responder no lab, o kit faz três coisas:
1. **Consumidores reais:** sites, mTLS, LDAPS, clientes Linux e autoenrollment, todos dependendo da PKI do lab como dependeriam da produção.
2. **Sonda contínua:** um teste por minuto, registrado em CSV, rodando antes, durante e depois da migração.
3. **Relatório:** disponibilidade e janelas de falha por serviço, que você cruza com os horários de cada passo.

---

## 1. Comece pelo uso real da produção

A coleta (`00-Coleta-Producao.ps1 -ExportIssued`) gera dois arquivos:
- **`resumo-por-template.csv`:** quantos certificados **válidos** existem por template e quantos vencem em 90 dias.
- **`resumo-por-solicitante.csv`:** quem pede certificado. Contas como `svc-ndes`, `svc-sccm`, servidores e appliances mostram as integrações.

Use os dois para preencher a tabela abaixo. Cada linha de uso real precisa de um consumidor no lab.

| Uso típico na produção (template) | Consumidor no lab | Teste na sonda | Por que quebra numa migração |
|---|---|---|---|
| Sites e APIs internas com TLS (*Web Server*) | `app01`, `app02` no servidor web (`31-Consumidores.ps1`) | `HTTPS` (Windows, revogação estrita) | CRL vencida ou inacessível; cadeia/AIA |
| Autenticação de máquina: Wi-Fi/VPN 802.1X, mTLS, NPS (*Computer / Workstation Authentication*) | Site `mtls`. O http.sys checa a revogação do certificado do cliente, como o NPS faz no EAP-TLS | `mTLS` + `AUTOENROLL` | O **servidor** precisa baixar a CRL da emissora para aceitar o cliente |
| Controladores de domínio: LDAPS, PKINIT, logon com smart card (*Kerberos Authentication*) | Certificado de DC por autoenrollment | `LDAPS` | Renovação do certificado do DC; revogação |
| Aplicações Linux, Java e appliances | LAB-LNX01 (`sonda-linux.sh`; no perfil Enxuto, crie com `-ComLinux`) | `HTTPS-LNX`, `HTTPS-CRL` | Cadeia incompleta; apps com CRL explícita (nginx `ssl_crl`, FreeRADIUS) |
| Integrações que pedem certificado por config string: NDES/SCEP, Intune Connector, SCCM, scripts | Pedido pelo **alias** (`ca01\PKILAB Issuing CA 01`) | `EMISSAO`, `CA-PING-ALIAS`, `DNS-ALIAS` | Alias sem SPN, DNS com cache, firewall para o IP novo |
| Autoenrollment de usuários e computadores | Template "LAB Workstation" (e "LAB Curta", abaixo) | `AUTOENROLL`, `CA-PING-AD` | Objeto em *Enrollment Services* apontando para o host antigo |
| Assinatura de código ou documentos (*Code Signing*) | Script assinado (opcional) | `ASSINATURA` | Validação com revogação |
| Certificados emitidos **antes** da migração | Amostras do `30-Popular-CA.ps1` | `AMOSTRA-VALIDA`, `AMOSTRA-REVOGADA` | URLs com hostname antigo (`%1`/`%2`) |

**O que o Azure não simula bem**, e como contornar:

| Uso | Contorno |
|---|---|
| VPN (RRAS não é suportado em VMs do Azure) | O site `mtls` faz o papel de "servidor que valida certificado de cliente" |
| 802.1X físico | Opcional: NPS no servidor web com certificado da emissora, testado da LAB-LNX01 com `eapol_test` (pacote `wpasupplicant`) em EAP-TLS |
| Intune/SCEP | Precisa de tenant. Simule o conector com um pedido via alias usando uma conta de serviço |
| Smart card | O cartão virtual (TPM) exige VM *Trusted Launch*. O kit cria VMs *Standard* para facilitar os checkpoints |

---

## 2. Instalar a sonda

**Windows:** no LAB-DC01 (perfil Enxuto) ou no LAB-CLI01 (Completo). Se tiver cota, uma segunda sonda numa VM separada do DC mostra o ponto de vista de uma estação comum.
```powershell
C:\pki-lab\monitor\50-Sonda.ps1 -Install -SamplesPath T:\amostras    # copia amostras e cria a tarefa (SYSTEM, 1/min)
C:\pki-lab\monitor\50-Sonda.ps1 -Once                                # um ciclo na tela, para conferir
```
Os resultados ficam em `C:\PKI-Sonda\sonda-<host>-<data>.csv`.

**Linux (LAB-LNX01, se existir).**
```bash
sudo ./sonda-linux.sh --install     # confia SÓ na root do lab e agenda 1/min no cron
./sonda-linux.sh                    # um ciclo na tela
```
Os resultados ficam em `/var/log/pki-sonda/`, no mesmo formato de CSV.

**O que cada teste faz:**

| Teste | Como | Observação |
|---|---|---|
| `HTTPS` | `curl.exe` do Windows (Schannel) | Revogação estrita: falha se não conseguir checar a CRL |
| `mTLS` | `curl.exe --cert LocalMachine\MY\<thumb>` com o certificado de autoenrollment | 200 = cliente aceito pelo servidor |
| `LDAPS` | Handshake TLS na porta 636 do DC com `checkCertificateRevocation` | |
| `CA-PING-ALIAS` / `CA-PING-AD` | `certutil -ping` pelo alias e pelo `dNSHostName` publicado no AD | Os dois caminhos que existem até a CA |
| `CRL` | Baixa cada CRL publicada e grava **horas até o nextUpdate** (coluna Value) | Base e delta separadas |
| `EMISSAO` | A cada 5 min, pede um certificado WebServer **pelo alias** de cada CA | |
| `AMOSTRA-*` | A cada 10 min, `certutil -verify -urlfetch` nas amostras | WARN = válida, mas alguma URL falhou (ex.: LDAP do host antigo) |
| `HTTPS-LNX` | curl/OpenSSL **sem** checagem de revogação | Comportamento padrão da maioria dos apps Linux |
| `HTTPS-CRL` | `openssl verify -crl_check` com a CRL do CDP | Comportamento de nginx `ssl_crl` e FreeRADIUS |

**Cache *warm* e *cold*.** A cada 5 ciclos a sonda Windows apaga o cache de URLs antes de testar (*cold*). Isso simula um cliente novo ou um servidor recém-reiniciado. Nos outros ciclos o cache fica (*warm*), como na maioria dos clientes. Na migração, os clientes *warm* costumam passar ilesos e os *cold* mostram o risco real.

---

## 3. Deixar o uso realista

1. **Mesmos períodos da produção.** Copie validade, CRL, delta e overlap da coleta para o `LabConfig.ps1`. São eles que definem quanto tempo os clientes aguentam com a CA parada.
2. **A delta manda na tolerância.** Com base de 1 semana e delta de 1 dia, quem usa delta aguenta só **~1 dia + overlap**, não 1 semana. O teste `CRL` mostra as duas.
3. **Volume:** use o `30-Popular-CA.ps1` com volume próximo ao da produção (ou uma fração conhecida e extrapole). Isso torna realistas o tempo de backup/restore e o tamanho da CRL.
4. **Renovação constante (template "LAB Curta"):** no `certtmpl.msc`:
   - Duplique *Workstation Authentication* com o nome **LAB Curta**.
   - Validade de **2 dias** e renovação de **1 dia**.
   - Dê a *Domain Computers* as permissões Enroll e Autoenroll.
   - Publique nas duas emissoras.

   Assim os clientes renovam todo dia e alguma renovação cai na janela de migração, como acontece na produção.
5. **Onda de reemissão:** depois da virada, rode *Reenroll All Certificate Holders* no template. Todos os clientes pedem de novo na mesma hora, o que testa a CA nova sob carga e o caminho de autoenrollment (`CA-PING-AD`).
6. **Mais de um cliente:** instale a sonda em 2 ou 3 VMs, por exemplo uma reiniciada no meio da janela. Clientes com caches diferentes se comportam de forma diferente.
7. **Firewall:** se a produção tem regras entre clientes e CA, replique-as no NSG da `snet-lab`. O IP da CA 2022 é **novo**.

---

## 4. Roteiro de execução (uma emissora)

| Momento | Ação | O que esperar na sonda |
|---|---|---|
| T-24h | Sonda rodando; anote a menor folga de `CRL` | 100% OK (linha de base) |
| T-1h | Se a folga da delta for menor que 2× a janela, publique CRL nova (`certutil -crl`) | Value de `CRL` sobe |
| T0 | `40-Origem-Backup.ps1 -StopService -UninstallRole` | `EMISSAO` e `CA-PING-*` da CA começam a falhar. **HTTPS, mTLS, LDAPS e amostras continuam OK** |
| T0+x | `41-Destino-Restaurar.ps1 ... -FixEnrollmentObject -PublishToOldLdapContainer` | `CA-PING-AD` volta (objeto do AD aponta para o host novo) |
| T0+y | `44-Alias-CA.ps1 -Alias ca01 -Target CA22-SUB01` | `DNS-ALIAS` muda de IP; `CA-PING-ALIAS` e `EMISSAO` voltam (após o TTL) |
| T0+z | `42-Validar.ps1` e revogação de uma amostra antiga | `AMOSTRA-REVOGADA` continua OK; `AMOSTRA-VALIDA` sem WARN |
| T+24h | Relatório | Indisponibilidade **só** de emissão, durante a janela |

Anote o horário UTC de cada passo e gere o relatório da janela:
```powershell
C:\pki-lab\monitor\52-Relatorio-Sonda.ps1 -Path C:\PKI-Sonda, \\LAB-LNX01-copia\pki-sonda `
    -From '2026-12-15T12:00Z' -To '2026-12-16T12:00Z' -OutFile C:\PKI-Sonda\janelas.csv
```
Para incluir os dados da sonda Linux, copie `/var/log/pki-sonda/*.csv` para a máquina onde roda o relatório (`scp`, ou copie e cole pelo Bastion).

O `janelas.csv` vira a evidência do ensaio: "a emissão ficou indisponível das HH:MM às HH:MM; nenhum consumidor foi afetado".

---

## 5. Testes de falha que mais ensinam

| Teste | Resultado esperado na sonda |
|---|---|
| **F1 – CRL vence** (README, seção 7) | `HTTPS`, `mTLS` e `LDAPS` falham **primeiro nos ciclos *cold***. `HTTPS-LNX` continua OK, porque o Linux não checa CRL. `HTTPS-CRL` falha. Isso mostra onde está o risco real |
| **F5 – Alias sem SPN** | Com NTLM liberado, nada muda (fallback). Com NTLM restrito, `CA-PING-ALIAS` e `EMISSAO` falham e `CA-PING-AD` continua OK |
| **F6 – Objeto de enrollment não atualizado** | O inverso: o alias funciona e `CA-PING-AD` e o autoenrollment falham |
| **Sem `-PublishToOldLdapContainer`** | `AMOSTRA-VALIDA` vira WARN (LDAP antigo), e uma revogação feita na CA nova **não aparece** para quem lê a CRL pelo LDAP |
| **Reiniciar o servidor web no meio da janela** (no Enxuto, o LAB-DC01) | O http.sys perde o cache e precisa baixar a CRL de novo: o mTLS mostra se a folga era suficiente |
