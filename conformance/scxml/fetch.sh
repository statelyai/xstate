#!/bin/sh
# Download the pinned data archive without installing the framework's dependencies.
set -eu
mkdir -p .audit/scion
cd .audit/scion
curl -fsSL https://registry.npmjs.org/@scion-scxml/test-framework/-/test-framework-2.0.16.tgz -o fixtures.tgz
expected='5rRd5CdFLUzmPaO43NSamBmhq6uW/0kUmUneEnqRSbAj0FiFVAINd1DfadUkdECT+xHLARCJZU7meQD4nqYyKw=='
test "$(openssl dgst -sha512 -binary fixtures.tgz | openssl base64 -A)" = "$expected"
tar -xzf fixtures.tgz package/test
