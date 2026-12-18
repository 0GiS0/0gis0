#!/bin/bash
set -e

npm run preview

diff_status=0
git --no-pager diff --no-index -- README.md README-preview.md || diff_status=$?
if [ "$diff_status" -gt 1 ]; then
    exit "$diff_status"
fi
