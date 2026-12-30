# CrackPay on a server of your own

The website (`web`, port 8400, static pages) and the demo API (`api`, port 8402), in containers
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
```

The API makes the seller's seed on its first start. Agents pay it from wallets of their own; the
server holds no agent wallet.

## The proxy

One domain serves both: the paid API and the seller's page go to `api`, everything else to `web`.
With MuxLedger's proxy, as `deploy/sites/crackpay.caddy` there:

```
crackpay.xyz {
	header Strict-Transport-Security "max-age=31536000"
	header -Server
	@api path /v1/* /seller /seller/*
	handle @api {
		reverse_proxy crackpay-api:8402
	}
	handle {
		reverse_proxy crackpay-web:8400
	}
}

www.crackpay.xyz {
	redir https://crackpay.xyz{uri} permanent
}

docs.crackpay.xyz {
	redir https://crackpay.xyz/docs{uri} permanent
}
```

Each name needs a DNS `A` record pointing at the server before the proxy starts, or Caddy cannot
get its certificates. The docs are served by `web` under `/docs/`; they are built into the image.

then `mux up -d --no-build --force-recreate proxy`.

## The connector

The website also serves the hosted connector at `/mcp` and the pay page at `/pay.html`; the proxy
needs no extra rule, since everything that is not the API already goes to `crackpay-web`. The
connector reaches the API by its name on the proxy network (`CONNECTOR_UPSTREAMS`, set in the
compose file), so the website still needs no route to the internet. It holds no keys and no
settings that are secret. For a domain of your own, set `SITE_URL`, `CONNECTOR_SELLERS` and
`CONNECTOR_UPSTREAMS` in the shell or an `.env` beside the compose file.

A passkey made on the pay page works only on the domain it was made on: moving the site to
another domain leaves users' passkey wallets behind on the old one.

## The keys

One volume holds a wallet seed: `crackpay-seller-data` (the seller's seed and its sessions). Back it
up; whoever has the seed has its funds. A new server makes a new seed, so revenue on another
machine stays with that machine's seed.

To keep revenue out of reach of this server, set `TREASURY_PAY_ADDRESS` to the Pay Address of a
wallet made elsewhere (`pnpm spike:wallet treasury`, on your own machine), and sweep:

```sh
docker compose -f deploy/docker-compose.yml run --rm api node --import tsx src/sweep.ts          # prices it
docker compose -f deploy/docker-compose.yml run --rm api node --import tsx src/sweep.ts --send
```

The server's seed then guards only payments that have not been swept yet.

## A new version

```sh
git pull && docker compose -f deploy/docker-compose.yml up -d --build
```

or bring a new image along and `docker compose -f deploy/docker-compose.yml up -d --no-build`.
