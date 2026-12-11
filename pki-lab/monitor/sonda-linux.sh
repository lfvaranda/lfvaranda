#!/usr/bin/env bash
# sonda-linux.sh - sonda de uso de certificados do lado Linux (LAB-LNX01, Ubuntu).
#
# Representa os clientes/servidores nao-Windows da producao (apps Java/Python, nginx,
# appliances). Diferenca importante em relacao ao Windows:
#   - curl/OpenSSL NAO baixam CRL nem AIA sozinhos: a maioria dos apps Linux nao sente uma
#     CRL vencida, mas quebra se o servidor nao enviar a cadeia (intermediaria) completa;
#   - apps que checam CRL explicitamente (nginx ssl_crl, FreeRADIUS, openssl -crl_check)
#     quebram quando a CRL vence. O teste HTTPS-CRL simula esse caso.
#
# Uso:
#   sudo ./sonda-linux.sh --install     # confia na root do lab e agenda 1 execucao/min (cron)
#   ./sonda-linux.sh                    # um ciclo, grava CSV em $OUT_DIR
#   sudo ./sonda-linux.sh --uninstall
#
# O CSV usa as mesmas colunas da sonda Windows; o 52-Relatorio-Sonda.ps1 le os dois.

set -u
DOMAIN="${DOMAIN:-pkilab.local}"
PKI_HOST="${PKI_HOST:-pki.$DOMAIN}"
APPS="${APPS:-app01 app02}"
OUT_DIR="${OUT_DIR:-/var/log/pki-sonda}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

HOST="$(hostname -s)"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
CSV="$OUT_DIR/sonda-${HOST}-$(date -u +%Y%m%d).csv"

csv_field() { printf '"%s"' "$(printf '%s' "$1" | tr '\r\n' '  ' | sed 's/"/""/g')"; }
add_result() { # test target result ms value detail
  mkdir -p "$OUT_DIR"
  [ -f "$CSV" ] || echo '"TimestampUtc","Host","Cache","Test","Target","Result","Ms","Value","Detail"' > "$CSV"
  { csv_field "$NOW"; printf ','; csv_field "$HOST"; printf ','; csv_field "n/a"; printf ','
    csv_field "$1"; printf ','; csv_field "$2"; printf ','; csv_field "$3"; printf ','
    csv_field "$4"; printf ','; csv_field "$5"; printf ','; csv_field "$6"; printf '\n'; } >> "$CSV"
  printf '%-12s %-28s %-5s %6sms %s %s\n' "$1" "$2" "$3" "$4" "$5" "$6"
}
ms_now() { date +%s%3N; }

install() {
  [ "$(id -u)" -eq 0 ] || { echo "rode com sudo"; exit 1; }
  echo "==> Baixando certificados de http://$PKI_HOST/CertEnroll/ e confiando apenas nas ROOTS (auto-assinadas)"
  curl -fsS "http://$PKI_HOST/CertEnroll/" | grep -oiE 'href="[^"]+\.crt"' | sed -E 's/^href="//I; s/"$//' | sort -u |
  while read -r href; do
    url="http://$PKI_HOST$href"; [[ "$href" == http* ]] && url="$href"
    f="$WORK/$(basename "$href" | sed 's/%20/_/g; s/ /_/g')"
    curl -fsS "$url" -o "$f.der" || continue
    openssl x509 -inform DER -in "$f.der" -out "$f.pem" 2>/dev/null || openssl x509 -in "$f.der" -out "$f.pem" || continue
    subj="$(openssl x509 -in "$f.pem" -noout -subject -nameopt RFC2253 | sed 's/^subject=//')"
    iss="$(openssl x509 -in "$f.pem" -noout -issuer -nameopt RFC2253 | sed 's/^issuer=//')"
    if [ "$subj" = "$iss" ]; then
      dest="/usr/local/share/ca-certificates/pkilab-$(basename "$f").crt"
      cp "$f.pem" "$dest" && echo "   root confiavel: $subj"
    else
      echo "   ignorada (intermediaria, deve vir do servidor): $subj"
    fi
  done
  update-ca-certificates >/dev/null && echo "   update-ca-certificates OK"
  install -d "$OUT_DIR"
  echo "* * * * * root DOMAIN=$DOMAIN PKI_HOST=$PKI_HOST APPS=\"$APPS\" OUT_DIR=$OUT_DIR $(readlink -f "$0") >/dev/null 2>&1" > /etc/cron.d/pki-sonda
  echo "==> Agendado em /etc/cron.d/pki-sonda (1/min). CSV em $OUT_DIR"
}

case "${1:-}" in
  --install)   install; exit 0 ;;
  --uninstall) rm -f /etc/cron.d/pki-sonda; echo "removido /etc/cron.d/pki-sonda"; exit 0 ;;
esac

for app in $APPS; do
  fqdn="$app.$DOMAIN"

  # 1) HTTPS "tipico Linux": valida cadeia, NAO checa revogacao
  t0=$(ms_now)
  out="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "https://$fqdn/" 2>&1)"; rc=$?
  t1=$(ms_now)
  if [ $rc -eq 0 ] && [ "${out: -3}" = "200" ]; then res=OK; else res=FAIL; fi
  add_result "HTTPS-LNX" "$fqdn" "$res" "$((t1-t0))" "" "rc=$rc $out"

  # 2) HTTPS com checagem de CRL (como nginx ssl_crl / FreeRADIUS): cadeia do servidor + CRL do CDP
  t0=$(ms_now)
  echo | timeout 15 openssl s_client -connect "$fqdn:443" -servername "$fqdn" -showcerts 2>/dev/null |
    awk -v dir="$WORK" '/BEGIN CERTIFICATE/{n++; p=1} p{print > (dir "/c" n ".pem")} /END CERTIFICATE/{p=0}'
  leaf="$WORK/c1.pem"
  if [ ! -s "$leaf" ]; then
    add_result "HTTPS-CRL" "$fqdn" "FAIL" "$(( $(ms_now)-t0 ))" "" "sem certificado do servidor"; continue
  fi
  : > "$WORK/inter.pem"; for c in "$WORK"/c[2-9].pem; do [ -s "$c" ] && cat "$c" >> "$WORK/inter.pem"; done
  [ -s "$WORK/inter.pem" ] || detail_chain="servidor NAO enviou a intermediaria; "
  cdp="$(openssl x509 -in "$leaf" -noout -ext crlDistributionPoints 2>/dev/null | grep -oE 'URI:http[^ ]+' | head -1 | sed 's/^URI://')"
  if [ -z "$cdp" ]; then
    add_result "HTTPS-CRL" "$fqdn" "FAIL" "$(( $(ms_now)-t0 ))" "" "${detail_chain:-}sem CDP HTTP no certificado"; rm -f "$WORK"/c*.pem; continue
  fi
  if curl -fsS --max-time 10 "$cdp" -o "$WORK/crl.der" 2>"$WORK/err"; then
    openssl crl -inform DER -in "$WORK/crl.der" -out "$WORK/crl.pem" 2>/dev/null || cp "$WORK/crl.der" "$WORK/crl.pem"
    if [ -s "$WORK/inter.pem" ]; then
      vout="$(openssl verify -crl_check -untrusted "$WORK/inter.pem" -CRLfile "$WORK/crl.pem" "$leaf" 2>&1)"
    else
      vout="$(openssl verify -crl_check -CRLfile "$WORK/crl.pem" "$leaf" 2>&1)"
    fi
    nu="$(openssl crl -in "$WORK/crl.pem" -noout -nextupdate 2>/dev/null | sed 's/^nextUpdate=//')"
    hrs=""; [ -n "$nu" ] && hrs=$(( ( $(date -d "$nu" +%s) - $(date +%s) ) / 3600 ))
    if echo "$vout" | grep -q ': OK$'; then res=OK; else res=FAIL; fi
    add_result "HTTPS-CRL" "$fqdn" "$res" "$(( $(ms_now)-t0 ))" "$hrs" "${detail_chain:-}$cdp $vout"
  else
    add_result "HTTPS-CRL" "$fqdn" "FAIL" "$(( $(ms_now)-t0 ))" "" "CRL inacessivel: $cdp $(cat "$WORK/err")"
  fi
  rm -f "$WORK"/c*.pem; unset detail_chain
done
