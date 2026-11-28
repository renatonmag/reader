# The F6 agent sandbox (docs/PRD F6 Agent Ingest Run.md, *The image*).
# Built with `npm run agent:image`; tagged llmwiki-agent:<SDK version>.
FROM node:22-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ripgrep tree socat tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && (id -u node >/dev/null 2>&1 && userdel -r node || true) \
 && useradd --uid 1000 --create-home --home-dir /home/agent --shell /bin/sh agent

WORKDIR /opt/agent
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY runner.mjs entrypoint.sh ./
# No setuid binaries (no-new-privileges already neutralizes them; this is belt and braces).
RUN chmod 0555 entrypoint.sh runner.mjs && chown -R root:root /opt/agent \
 && find / -xdev -perm -4000 -type f -exec chmod u-s {} + \
 && find / -xdev -perm -2000 -type f -exec chmod g-s {} +

USER agent
WORKDIR /wiki
ENTRYPOINT ["tini", "--", "/opt/agent/entrypoint.sh"]
