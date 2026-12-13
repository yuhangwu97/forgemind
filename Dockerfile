FROM rust:1-bookworm AS deps
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
RUN mkdir src && touch src/main.rs && cargo fetch --locked --target "$(rustc -vV | sed -n 's/^host: //p')"

FROM deps AS build
COPY src src
COPY examples examples
COPY web web
RUN --mount=type=cache,target=/build/target cargo build --release --locked --offline && strip -o /forgemind target/release/forgemind && mkdir /data && chown 10001:10001 /data

FROM debian:bookworm-slim
COPY --from=build /forgemind /usr/local/bin/forgemind
COPY --from=build --chown=10001:10001 /data /data
USER 10001:10001
ENV FORGEMIND_HOME=/data FORGEMIND_BIND=0.0.0.0 FORGEMIND_TEAM=1
EXPOSE 18788
VOLUME ["/data"]
ENTRYPOINT ["forgemind"]
CMD ["start"]
