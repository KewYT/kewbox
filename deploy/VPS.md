# Kewbox на VPS с HTTPS

Схема: интернет → **Caddy** (порты 80/443, сам выпускает сертификат) → **Kewbox** на `127.0.0.1:3000`.
Снаружи Kewbox напрямую не виден, адрес посетителя сервер берёт из `X-Forwarded-For`, которому
верит только с этой же машины (`KEWBOX_TRUST_PROXY=loopback`). Поэтому лимиты на вход, регистрацию
и сброс пароля считаются для каждого посетителя отдельно, а не один на всех.

Нужно: VPS с Ubuntu 22.04/24.04 (1 ГБ памяти хватит), домен, у которого A-запись указывает на IP VPS.

> Если пользователи — граждане РФ, по 152-ФЗ их данные нужно хранить на сервере в России
> и подать уведомление об обработке персональных данных в Роскомнадзор (pd.rkn.gov.ru).
> Выбирайте VPS с дата-центром в РФ.

## 1. Подготовка сервера (один раз)

```bash
sudo apt update && sudo apt -y upgrade
sudo apt -y install git curl ufw debian-keyring debian-archive-keyring apt-transport-https

# Node.js 24 (нужен ≥ 22.5 — для встроенного node:sqlite)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs

# Caddy
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt -y install caddy

# Брандмауэр: только SSH и веб
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw --force enable
```

## 2. Пользователь и файлы

```bash
sudo useradd --system --home /opt/kewbox --shell /usr/sbin/nologin kewbox
sudo mkdir -p /opt/kewbox /var/backups/kewbox
```

Код скопируйте с ПК (из папки `kewbox-node`, **без** `data`, `node_modules`, `backups`, `_old`, `bak*`, `.env`) —
например, через `git clone` своего репозитория или `scp`. Затем:

```bash
cd /opt/kewbox
sudo npm ci --omit=dev
sudo cp deploy/env.vps.example .env && sudo nano .env      # домен, почта, ключи
sudo mkdir -p data cache
sudo chown -R kewbox:kewbox /opt/kewbox /var/backups/kewbox
sudo chmod 600 /opt/kewbox/.env
```

## 3. Перенос данных с домашнего ПК (если нужно)

1. Дома остановите Kewbox (`Kewbox-stop.vbs`) — иначе база может скопироваться посередине записи.
2. Заархивируйте папку `data` и перенесите на VPS: `scp data.zip user@VPS:/tmp/`.
3. На VPS:
   ```bash
   sudo systemctl stop kewbox 2>/dev/null
   cd /opt/kewbox && sudo rm -rf data && sudo unzip /tmp/data.zip -d . && sudo chown -R kewbox:kewbox data
   ```

Telegram-бот: один токен работает только на одном сервере. Дома уберите `KEWBOX_TELEGRAM_TOKEN` из `.env`.

## 4. Запуск

```bash
sudo cp deploy/kewbox.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now kewbox
sudo systemctl status kewbox          # должно быть active (running)

sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile        # замените kewbox.example.com на свой домен
sudo systemctl reload caddy
```

Откройте `https://ваш-домен` — замок в адресной строке, страница входа.

## 5. Проверка

```bash
curl -I https://ваш-домен                       # 200, есть strict-transport-security
curl -I http://ваш-домен                        # 308 → https
curl -s -o /dev/null -w '%{http_code}\n' http://ВАШ_IP:3000/   # 000 — порт снаружи закрыт
journalctl -u kewbox -n 50                       # журнал Kewbox
```

## Обновление кода

```bash
cd /opt/kewbox && sudo -u kewbox git pull     # или скопируйте файлы заново
sudo npm ci --omit=dev
sudo systemctl restart kewbox
```

## Бэкапы

Автобэкап включается в админке (пишет в `/var/backups/kewbox`). Раз в неделю копируйте эту папку
к себе: `scp -r user@VPS:/var/backups/kewbox ./kewbox-backups`. Восстановление — `node restore.js`
(сначала `sudo systemctl stop kewbox`, потом `sudo -u kewbox node restore.js …`).
