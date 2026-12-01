FROM neo4j:5.26.33

USER root

RUN set -eux; \
    cp "${NEO4J_HOME}"/labs/apoc-*-core.jar "${NEO4J_HOME}"/plugins/; \
    chown neo4j:neo4j "${NEO4J_HOME}"/plugins/apoc-*-core.jar

COPY docker/neo4j/apoc.conf "${NEO4J_HOME}/conf/apoc.conf"

USER neo4j
