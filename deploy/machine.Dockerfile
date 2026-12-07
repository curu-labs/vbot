# Persistent Per-User Cloud Machine Image (`vcoder-runner` + `vm-browserd` + Xvnc/Chromium/noVNC)
FROM rust:1.93-bookworm AS runner-builder
WORKDIR /src
COPY specs/ ./specs/
COPY crates/ ./crates/
RUN cargo build --release --locked --manifest-path crates/Cargo.toml -p vcoder-runner

FROM golang:1.26-bookworm AS browserd-builder
WORKDIR /src/cloud
COPY cloud/ ./
RUN CGO_ENABLED=0 go build -o /out/vm-browserd ./cmd/vm-browserd

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git jq ripgrep python3 bash \
    chromium tigervnc-standalone-server xfwm4 websockify novnc \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 -s /bin/bash box \
    && mkdir -p /workspace && chown box:box /workspace

COPY --from=runner-builder /src/crates/target/release/vcoder-runner /usr/local/bin/vcoder-runner
COPY --from=browserd-builder /out/vm-browserd /usr/local/bin/vm-browserd

USER box
WORKDIR /workspace
ENV HOME=/home/box \
    DISPLAY=:10 \
    VBOT_AUTO_CHROMIUM=1

ENTRYPOINT ["/bin/bash", "-lc", "Xvnc :10 -rfbport 5910 -geometry 1280x800 -SecurityTypes None -localhost yes >/tmp/xvnc.log 2>&1 & xfwm4 >/tmp/xfwm4.log 2>&1 & websockify --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5910 >/tmp/novnc.log 2>&1 & vm-browserd -addr 127.0.0.1:9330 -workspace /workspace -display :10 >/tmp/browserd.log 2>&1 & exec vcoder-runner --connect \"${VCODER_CONTROL_WS}\" --runner-id \"${VCODER_RUNNER_ID}\" --workspace /workspace --mode vm ${VCODER_DEVICE_TOKEN:+--token \"${VCODER_DEVICE_TOKEN}\"}" ]
