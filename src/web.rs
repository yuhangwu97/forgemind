//! Explicit allowlist for the embedded Studio, login and published pages.
//! Keep static resources on the same router and middleware as the API.
use crate::App;
use axum::{Router, response::Html, routing::get};

pub fn routes() -> Router<App> {
    let mut routes = Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/app/{id}",
            get(|| async { Html(include_str!("../web/published.html")) }),
        )
        .route(
            "/app/{id}/records",
            get(|| async { Html(include_str!("../web/records.html")) }),
        )
        .route(
            "/guide.md",
            get(|| async { include_str!("../examples/入门指南.md") }),
        );
    macro_rules! assets {
        ($mime:literal, $($name:literal),+ $(,)?) => {
            $(
                routes = routes.route(concat!("/", $name), get(|| async {
                    (
                        [("content-type", concat!($mime, "; charset=utf-8"))],
                        include_str!(concat!("../web/", $name)),
                    )
                }));
            )+
        };
    }

    assets!(
        "text/javascript",
        "i18n.js",
        "tools-en.js",
        "graph-en.js",
        "graph.js",
        "workflow.js",
        "enterprise.js",
        "marketplace.js",
        "application-studio.js",
        "page-builder.js",
        "records.js",
        "connectors.js",
        "practice.js",
        "tools.js",
        "automation.js",
        "workspace.js",
        "dsh.js",
        "stock-assistant.js",
        "app-library.js",
        "scenarios.js",
        "case-board.js",
        "market.js",
        "fulfillment.js",
        "inbox.js",
        "providers.js",
        "history.js",
        "designer.js",
        "release.js",
        "editing.js",
        "dashboard.js",
        "versions.js",
        "diagnostics.js",
        "start.js",
        "knowledge.js",
        "input-fields.js",
        "form-builder.js",
        "delivery.js",
        "delivery-progress.js",
        "run-form.js",
        "trial.js",
        "navigation.js",
        "app.js",
        "published.js",
        "team.js",
    );
    assets!(
        "text/css",
        "graph.css",
        "tools.css",
        "applications.css",
        "records.css",
        "page-builder.css",
        "team.css",
        "automation.css",
        "workspace.css",
        "dsh.css",
        "stock-assistant.css",
        "app-library.css",
        "market.css",
        "scenarios.css",
        "form-builder.css",
        "delivery.css",
        "case-board.css",
        "fulfillment.css",
        "inbox.css",
        "providers.css",
        "history.css",
        "designer.css",
        "studio-guide.css",
        "editing.css",
        "dashboard.css",
        "versions.css",
        "diagnostics.css",
        "start.css",
    );
    routes
}
