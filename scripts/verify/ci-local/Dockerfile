# ci-local: an ubuntu-latest stand-in for running the "Verify gate" jobs of ci.yml on a
# dev box. It carries only what the jobs' `uses:` actions provide on a GitHub runner
# (node; pnpm, installed standalone as pnpm/action-setup does, since node 25+ ships no
# corepack; git; docker with its own daemon per job, as a runner has; kubectl, which
# ubuntu-latest ships; openssh-client, which it ships too; gitleaks for the gitleaks action). Everything the jobs install
# themselves in `run:` steps (shellcheck, yamllint, bats, cosign, ...) is installed by
# those steps, exactly as in CI. Jobs run as the non-root user `runner` (uid 1001) with
# passwordless sudo and the docker group, as on ubuntu-latest. The container itself starts as
# root (dind and the cleanup need it) and drops to runner for the workspace copy and the job
# (jobRunArgs in lib.mjs). The base follows the Ubuntu release behind `ubuntu-latest`: take a
# dependabot bump of it only once GitHub's runner image has moved too. There is deliberately no USER directive: the clone container in
# ci-local.mjs uses this image too and must write as root.
FROM ubuntu:24.04

ARG NODE_VERSION=26.1.0
ARG PNPM_VERSION=10.33.0
ARG GITLEAKS_VERSION=8.28.0
ARG KUBECTL_VERSION=v1.37.4
# Published sha256 of each download; change it together with its version.
ARG NODE_SHA256=9fc6f21b6c4a62439727123e510e9c39febb2f563738f4927cd3e0b288c9b3c9
ARG GITLEAKS_SHA256=a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb
ARG DOCKER_APT_SHA256=1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570
ARG KUBECTL_SHA256=dbb78632a3ce9f64c5dbe98bf4200d3063ef67f806745cdf95caf0e1497f4ca8
# The Docker ubuntu-latest ships (runner image 20261129). Not Ubuntu's docker.io (29.1.3): it
# fails a digest-pinned `type: image` mount with "file name too long", which 28.0.4 handles.
ARG DOCKER_VERSION=28.0.4
ARG COMPOSE_VERSION=2.38.2
ARG BUILDX_VERSION=0.39.1

ENV DEBIAN_FRONTEND=noninteractive \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git sudo python3 python3-pip xz-utils jq gettext-base make unzip file libatomic1 \
      iptables openssh-client \
 && rm -rf /var/lib/apt/lists/*

# Docker from Docker's own signed apt repo, versions pinned; a version the repo lacks fails the build.
RUN install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "${DOCKER_APT_SHA256}  /etc/apt/keyrings/docker.asc" | sha256sum -c - \
 && chmod a+r /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" \
      > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      "docker-ce=5:${DOCKER_VERSION}-*" "docker-ce-cli=5:${DOCKER_VERSION}-*" containerd.io \
      "docker-compose-plugin=${COMPOSE_VERSION}-*" "docker-buildx-plugin=${BUILDX_VERSION}-*" \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 \
 && rm /tmp/node.tar.xz \
 && npm install -g "pnpm@${PNPM_VERSION}"

RUN curl -fsSLo /tmp/gitleaks.tar.gz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
 && echo "${GITLEAKS_SHA256}  /tmp/gitleaks.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/gitleaks.tar.gz -C /usr/local/bin gitleaks \
 && rm /tmp/gitleaks.tar.gz

RUN curl -fsSLo /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
 && echo "${KUBECTL_SHA256}  /usr/local/bin/kubectl" | sha256sum -c - \
 && chmod +x /usr/local/bin/kubectl

# Each job runs its own daemon (Docker-in-Docker); see dind-start.sh.
COPY dind-start.sh /usr/local/bin/ci-local-dind
RUN chmod +x /usr/local/bin/ci-local-dind

# The source volume is cloned by another uid than the one that reads it.
RUN git config --system --add safe.directory '*'

WORKDIR /w

# The ubuntu-latest user: runner, uid/gid 1001, passwordless sudo, member of docker (the group
# docker-ce created) so it can use the job container's own dockerd socket. Appended after the
# heavy layers so the apt/node layer cache survives.
RUN groupadd --gid 1001 runner \
 && useradd --uid 1001 --gid 1001 --groups docker --create-home --home-dir /home/runner --shell /bin/bash runner \
 && echo 'runner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/runner \
 && echo 'Defaults:runner env_keep += "DEBIAN_FRONTEND"' >> /etc/sudoers.d/runner \
 && chmod 0440 /etc/sudoers.d/runner \
 && mkdir -p /pnpm-store \
 && chown runner:runner /w /pnpm-store

# `pip install` as the user (the yamllint step does) lands in ~/.local/bin.
ENV PATH=/home/runner/.local/bin:$PATH
