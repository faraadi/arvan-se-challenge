#!/bin/sh
set -eu

# Runs once, on first initialization of the postgres data volume. Creates the
# database the integration/e2e suites use on the same instance.
psql \
	--username "$POSTGRES_USER" \
	--dbname postgres \
	--set ON_ERROR_STOP=1 \
	--command "CREATE DATABASE \"${TEST_DB_NAME:-capacity_test}\";"
