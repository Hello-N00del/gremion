# ci-local: an ubuntu-latest stand-in for running the "Verify gate" jobs of ci.yml on a
# dev box. It carries only what the jobs' `uses:` actions provide on a GitHub runner
# (node; pnpm, installed standalone as pnpm/action-setup does, since node 25+ ships no
# corepack; git; docker with its own daemon per job, as a runner has; kubectl, which
# ubuntu-latest ships; gitleaks for the gitleaks action). Everything the jobs install
# themselves in `run:` steps (shellcheck, yamllint, bats, cosign, ...) is installed by
# those steps, exactly as in CI.
FROM ubuntu:24.04

ARG NODE_VERSION=26.1.0
ARG PNPM_VERSION=10.33.0
ARG GITLEAKS_VERSION=8.28.0
ARG KUBECTL_VERSION=v1.37.4

ENV DEBIAN_FRONTEND=noninteractive \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git sudo python3 python3-pip xz-utils jq gettext-base make unzip file libatomic1 \
      docker.io docker-buildx docker-compose-v2 iptables \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      | tar -xJ -C /usr/local --strip-components=1 \
 && npm install -g "pnpm@${PNPM_VERSION}"

RUN curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
      | tar -xz -C /usr/local/bin gitleaks

RUN curl -fsSLo /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
 && chmod +x /usr/local/bin/kubectl

# Each job runs its own daemon (Docker-in-Docker); see dind-start.sh.
COPY dind-start.sh /usr/local/bin/ci-local-dind
RUN chmod +x /usr/local/bin/ci-local-dind

# The source volume is cloned by another uid than the one that reads it.
RUN git config --system --add safe.directory '*'

WORKDIR /w
