# Thin wrappers so nothing needs a local Node install.
DC = docker compose
RUN = $(DC) run --rm --no-deps server

.PHONY: up down build test typecheck sh install prod logs e2e content pipeline audio

up:            ## start dev client (5173) + server (8787) with hot reload
	$(DC) up --build

down:
	$(DC) down

install:       ## reinstall deps after editing package.json
	$(DC) build && $(DC) run --rm --no-deps -V server npm install

test:
	$(RUN) npm test

typecheck:
	$(RUN) npm run typecheck

build:
	$(RUN) npm run build

sh:
	$(RUN) sh

logs:
	$(DC) logs -f

prod:          ## production image: client + server on :8787 (SERVER_PORT)
	$(DC) --profile prod up --build game

e2e:           ## Playwright end-to-end tests against the running dev stack
	$(DC) --profile e2e run --rm e2e

content:       ## rebuild packages/content/dist/content-<hash>.json (and bundle.json)
	$(RUN) npm run content

audio:         ## synthesise + encode the recorded sound effects (Opus in Ogg)
	$(RUN) npm run audio

pipeline:      ## optimize assets/**/*.glb → apps/client/public/assets/
	$(RUN) npm run pipeline
