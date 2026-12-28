# Publish documentation from released revisions

Status: Accepted. Extends [ADR 0016](0016-automate-releases-with-changesets.md) for documentation deployment.

The public website documents the published package because `main` can contain unreleased builders and behavior. Deploy the validated documentation artifact automatically only after the root package is published successfully, replacing deployment after every validated merge to `main`.

Manual deployment may rebuild a verified published version. A documentation correction ships as a patch release, because a separate correction path could not accept any reviewed commit on `main`.

The npm registry's own metadata proves nothing about a tarball that it also serves. Trust the Sigstore attestation instead: it must bind the package name, version, and tarball digest to the release workflow and to the tagged commit on `main`.

Display the documentation build's package version and link to that exact npm version. Verify its static package-version metadata before deployment. Continue checking documentation on every pull request. A separate development site remains deferred.
