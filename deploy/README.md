# CrackPay on a server of your own

The website with its playground (`web`, port 8400) and the demo API (`api`, port 8402), in containers
next to a proxy on the same server that serves your domain over HTTPS. This follows the arrangement
MuxLedger documents as "another app on the same server": the proxy reaches the two services on the
network `neighbours`, and they reach the internet by a network of their own.

## The image

On the server, as MuxLedger is set up: clone the repository and build there.

```sh
git clone https://github.com/Onasachi/CrackPay-.git /opt/crackpay && cd /opt/crackpay
docker compose -f deploy/docker-compose.yml build
```

On a small server (2 GB, or one core), build on another machine for the server's processor and
bring the image along instead:

```sh
docker build --platform linux/amd64 -t crackpay .
docker save crackpay | gzip | ssh <server> 'gunzip | docker load'
```

## Running it

On the server, in `/opt/crackpay`:

```sh
docker network create --internal --subnet 10.89.0.0/24 neighbours     # once, if it is not there
cp deploy/crackpay.env.example deploy/crackpay.env && chmod 600 deploy/crackpay.env   # then fill it in
docker compose -f deploy/docker-compose.yml up -d
docker compose -f deploy/docker-compose.yml logs web | grep "fund the playground"
```

The last line prints the Pay Address of the playground's agent. It starts empty: send it a dollar or
two of USDT on BNB Smart Chain from anomapay.app. Whatever is there is what the public can spend,
at most `PLAYGROUND_DAILY_LIMIT` a day.

## The proxy

One domain serves both: the paid API and the seller's page go to `api`, everything else to `web`.
With MuxLedger's proxy, as `deploy/sites/crackpay.caddy` there:

```
crackpay.example.com {
	header Strict-Transport-Security "max-age=31536000"
	header -Server
	@api path /v1/* /seller /seller/*
	handle @api {
		reverse_proxy crackpay-api:8402
	}
	handle {
		reverse_proxy crackpay-web:8400 {
			flush_interval -1
		}
	}
}
```

then `mux up -d --no-build --force-recreate proxy`. `flush_interval -1` lets the playground's steps
reach the page as they happen.

## The pages on Vercel

The server serves the pages itself, so Vercel is optional. To serve them from Vercel instead, make a
project with the root directory `apps/web/public`, set `CRACKPAY_API_BASE` there to this server's
address (`https://crackpay.example.com`), and put the Vercel site's address in `ALLOWED_ORIGINS` here.

## The keys

Two volumes hold the wallet seeds: `crackpay-seller-data` (the seller's seed and its sessions) and
`crackpay-agent-data` (the playground agent's seed and its ledger). Back both up; whoever has a
seed has its funds. A new server makes new seeds, so revenue on another machine stays with that
machine's seed.

## A new version

```sh
git pull && docker compose -f deploy/docker-compose.yml up -d --build
```

or bring a new image along and `docker compose -f deploy/docker-compose.yml up -d --no-build`.
