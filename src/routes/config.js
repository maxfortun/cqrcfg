import { authHook } from '../middleware/auth.js';
import { authzHook, hasPermission } from '../middleware/authz.js';
import { normalizePathHook } from '../middleware/normalizePath.js';
import {
  getSubtree,
  getSubtreeWithFilter,
  getSubtreeWithJsonPath,
  getNode,
  listPaths,
  searchPaths,
  patchNode,
  putNode,
  deleteSubtree,
  promoteNode,
  bulkUpdateNodes,
} from '../services/configService.js';
import { ConflictError } from '../storage/interface.js';
import { hasWildcard } from '../storage/interface.js';
import { getStorage } from '../storage/index.js';
import { resolveImports } from '../services/importResolver.js';
import { ImportError } from '../utils/imports.js';
import { parseBulkUpdateBody, buildBulkTransform } from '../utils/bulkUpdate.js';

function getAuthorOptions(request) {
  const storage = getStorage();
  if (!storage.extractAuthorFromClaims) return {};
  const author = storage.extractAuthorFromClaims(request.user?.claims);
  return author ? { author } : {};
}

function getExpectedRevision(request) {
  return request.query?.rev || undefined;
}

/**
 * Resolve ___import tags in a tree unless raw=true was requested.
 * Sends an error response and returns undefined if resolution fails.
 */
async function resolveForResponse(tree, request, reply, raw) {
  if (raw) return tree;

  try {
    return await resolveImports(tree, { path: request.configPath, user: request.user });
  } catch (err) {
    if (!(err instanceof ImportError)) throw err;

    const forbidden = err.code === 'FORBIDDEN_SOURCE';
    reply.code(forbidden ? 403 : 422).send({
      error: forbidden ? 'Forbidden' : 'Unprocessable Entity',
      message: err.message,
      code: err.code,
      source: err.source,
      importedFrom: err.importedFrom,
    });
    return undefined;
  }
}

/**
 * Helper to check authorization inline (for routes with conditional auth)
 */
async function checkAuthz(request, reply, requiredAction) {
  const user = request.user;
  const requestedPath = request.configPath;

  if (!user || !requestedPath) {
    reply.code(500).send({
      error: 'Internal Server Error',
      message: 'Authorization check failed: missing user or path',
    });
    return false;
  }

  const permissions = user.permissions || [];

  const hasAccess = permissions.some((perm) => {
    // Check if permission path is a valid prefix of the requested path
    if (perm.path !== requestedPath && !requestedPath.startsWith(perm.path + '/')) {
      return false;
    }
    const actions = perm.allow || [];
    return actions.includes(requiredAction);
  });

  if (!hasAccess) {
    reply.code(403).send({
      error: 'Forbidden',
      message: `Access denied: no ${requiredAction} permission for path ${requestedPath}`,
    });
    return false;
  }

  return true;
}

function checkAuthzForPath(user, path, requiredAction) {
  return hasPermission(user, path, requiredAction);
}

export default async function configRoutes(fastify) {
  // Common preHandler hooks for all routes
  const commonHooks = [authHook, normalizePathHook];

  // GET /config and GET /config/*
  // If path ends with '/', returns list of paths (requires 'list' permission)
  //   - Supports wildcards: * (single segment), ** (multi-segment), ? (single char)
  //   - Example: GET /config/app*/db/ matches /config/app1/db and /config/app2/db
  // Otherwise, returns the full JSON subtree (requires 'read' permission)
  async function getHandler(request, reply) {
    const path = request.configPath;
    const originalUrl = request.url;

    // Check if this is a LIST request (path ends with /)
    const isListRequest = originalUrl.endsWith('/');

    if (isListRequest) {
      // Check list permission
      const authzResult = await checkAuthz(request, reply, 'list');
      if (authzResult === false) return;

      let paths;

      // Check for wildcard search - pattern conversion happens in storage layer
      if (hasWildcard(path)) {
        paths = await searchPaths(path);
      } else {
        paths = await listPaths(path);
      }

      return { keys: paths };
    } else {
      // Check read permission
      const authzResult = await checkAuthz(request, reply, 'read');
      if (authzResult === false) return;

      const { jsonPath, rev, raw: rawParam, ...filters } = request.query || {};
      const raw = rawParam === 'true' || rawParam === '1';

      // jsonPath is mutually exclusive with key-value filters
      if (jsonPath !== undefined) {
        if (Object.keys(filters).length > 0) {
          return reply.code(400).send({
            error: 'Bad Request',
            message: 'The jsonPath parameter cannot be combined with key-value filter parameters',
          });
        }

        if (!jsonPath || typeof jsonPath !== 'string') {
          return reply.code(400).send({
            error: 'Bad Request',
            message: 'The jsonPath parameter must be a non-empty string',
          });
        }

        let tree;
        try {
          tree = await getSubtreeWithJsonPath(path, jsonPath);
        } catch (err) {
          return reply.code(400).send({
            error: 'Bad Request',
            message: `Invalid JSONPath expression: ${jsonPath} — ${err.message}`,
          });
        }

        if (tree === null) {
          return reply.code(404).send({
            error: 'Not Found',
            message: `No configuration found at path ${path} matching JSONPath: ${jsonPath}`,
          });
        }

        return resolveForResponse(tree, request, reply, raw);
      }

      // Apply query parameter filters at storage layer if any
      const hasFilters = Object.keys(filters).length > 0;

      if (hasFilters) {
        const tree = await getSubtreeWithFilter(path, filters);
        if (tree === null) {
          return reply.code(404).send({
            error: 'Not Found',
            message: `Configuration at path ${path} does not match filter criteria`,
          });
        }
        return resolveForResponse(tree, request, reply, raw);
      }

      // For non-filtered reads, try to get the single node first (includes revision)
      const node = await getNode(path);
      if (node && node.revision) {
        reply.header('cqrcfg-revision', node.revision);
      }

      const tree = await getSubtree(path);
      if (tree === null) {
        return reply.code(404).send({
          error: 'Not Found',
          message: `No configuration found at path: ${path}`,
        });
      }

      return resolveForResponse(tree, request, reply, raw);
    }
  }

  fastify.get('/', { preHandler: [authHook, normalizePathHook] }, getHandler);
  fastify.get('/*', { preHandler: [authHook, normalizePathHook] }, getHandler);

  // Shared handler for POST and PATCH - both do merge (preserve missing values)
  async function mergeHandler(request, reply) {
    const destPath = request.configPath;
    const { from } = request.query;

    // Check write permission on destination
    if (!checkAuthzForPath(request.user, destPath, 'write')) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: `Access denied: no write permission for path ${destPath}`,
      });
    }

    let data;

    if (from) {
      // Merge from another path
      const normalizedSource = from.startsWith('/config')
        ? from
        : `/config${from.startsWith('/') ? '' : '/'}${from}`;

      if (normalizedSource === destPath) {
        return reply.code(400).send({
          error: 'Bad Request',
          message: 'Source and destination paths must be different',
        });
      }

      // Check read permission on source
      if (!checkAuthzForPath(request.user, normalizedSource, 'read')) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: `Access denied: no read permission for source path ${normalizedSource}`,
        });
      }

      // Get source config
      data = await getSubtree(normalizedSource);

      if (data === null) {
        return reply.code(404).send({
          error: 'Not Found',
          message: `No configuration found at source path: ${normalizedSource}`,
        });
      }
    } else {
      // Default: data from body
      data = request.body;

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return reply.code(400).send({
          error: 'Bad Request',
          message: 'Request body must be a JSON object',
        });
      }
    }

    const options = {
      ...getAuthorOptions(request),
      expectedRevision: getExpectedRevision(request),
    };

    try {
      const result = await patchNode(destPath, data, options);

      if (result.revision) {
        reply.header('cqrcfg-revision', result.revision);
      }

      return {
        path: destPath,
        data: result.data,
        revision: result.revision,
        message: 'Configuration merged successfully',
      };
    } catch (err) {
      if (err instanceof ConflictError) {
        return reply.code(409).send({
          error: 'Conflict',
          message: err.message,
          currentRevision: err.currentRevision,
        });
      }
      throw err;
    }
  }

  /**
   * POST /config/*
   * Merge partial data into existing node (upsert) - missing values are preserved
   *
   * Default: data from request body
   * With ?from=/other/path: merge from another config path
   *
   * Special case: POST /config/.../promote — promotes config to the promotion branch
   */
  fastify.post('/*', {
    preHandler: [authHook, normalizePathHook],
  }, async (request, reply) => {
    // Handle promote action when path ends with /promote
    if (request.configPath.endsWith('/promote')) {
      request.configPath = request.configPath.replace(/\/promote$/, '');

      const authzResult = await checkAuthz(request, reply, 'write');
      if (authzResult === false) return;

      const options = getAuthorOptions(request);

      try {
        const result = await promoteNode(request.configPath, options);
        return { promoted: true, path: result.path, targetBranch: result.targetBranch };
      } catch (err) {
        if (err.code === 'PROMOTION_NOT_CONFIGURED') {
          return reply.code(400).send({ error: 'Bad Request', message: err.message });
        }
        if (err.code === 'NOT_FOUND') {
          return reply.code(404).send({ error: 'Not Found', message: err.message });
        }
        if (err.code === 'TARGET_BRANCH_NOT_FOUND') {
          return reply.code(502).send({ error: 'Bad Gateway', message: err.message });
        }
        throw err;
      }
    }

    // Bulk update: POST /config/<base>/___bulk-update
    if (request.configPath.endsWith('/___bulk-update')) {
      const basePath = request.configPath.replace(/\/___bulk-update$/, '');
      const parsed = parseBulkUpdateBody(request.body, basePath);
      if (parsed.error) {
        return reply.code(400).send({ error: 'Bad Request', message: parsed.error });
      }

      // All-or-nothing: one unauthorized path rejects the whole batch
      const denied = parsed.paths.find((p) => !checkAuthzForPath(request.user, p, 'write'));
      if (denied) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: `Access denied: no write permission for path ${denied}`,
        });
      }

      const result = await bulkUpdateNodes(
        parsed.paths,
        buildBulkTransform(parsed.filters, parsed.set),
        getAuthorOptions(request),
      );
      return {
        updated: result.updated,
        skipped: result.skipped,
        revision: result.revision,
        message: `Updated ${result.updated.length} of ${parsed.paths.length} configurations`,
      };
    }

    return mergeHandler(request, reply);
  });

  /**
   * PATCH /config/*
   * Same as POST - merge partial data (preserve missing values)
   */
  fastify.patch('/*', {
    preHandler: [authHook, normalizePathHook],
  }, mergeHandler);

  /**
   * PUT /config/*
   * Fully replace node data
   *
   * Default: data from request body
   * With ?from=/other/path: clone from another config path
   */
  fastify.put('/*', {
    preHandler: [authHook, normalizePathHook],
  }, async (request, reply) => {
    const destPath = request.configPath;
    const { from } = request.query;

    // Check write permission on destination
    if (!checkAuthzForPath(request.user, destPath, 'write')) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: `Access denied: no write permission for path ${destPath}`,
      });
    }

    let data;

    if (from) {
      // Clone from another path
      const normalizedSource = from.startsWith('/config')
        ? from
        : `/config${from.startsWith('/') ? '' : '/'}${from}`;

      if (normalizedSource === destPath) {
        return reply.code(400).send({
          error: 'Bad Request',
          message: 'Source and destination paths must be different',
        });
      }

      // Check read permission on source
      if (!checkAuthzForPath(request.user, normalizedSource, 'read')) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: `Access denied: no read permission for source path ${normalizedSource}`,
        });
      }

      // Get source config
      data = await getSubtree(normalizedSource);

      if (data === null) {
        return reply.code(404).send({
          error: 'Not Found',
          message: `No configuration found at source path: ${normalizedSource}`,
        });
      }
    } else {
      // Default: data from body
      data = request.body;

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return reply.code(400).send({
          error: 'Bad Request',
          message: 'Request body must be a JSON object',
        });
      }
    }

    const options = {
      ...getAuthorOptions(request),
      expectedRevision: getExpectedRevision(request),
    };

    try {
      const result = await putNode(destPath, data, options);

      if (result.revision) {
        reply.header('cqrcfg-revision', result.revision);
      }

      return {
        path: destPath,
        data: result.data,
        revision: result.revision,
        message: 'Configuration replaced successfully',
      };
    } catch (err) {
      if (err instanceof ConflictError) {
        return reply.code(409).send({
          error: 'Conflict',
          message: err.message,
          currentRevision: err.currentRevision,
        });
      }
      throw err;
    }
  });

  /**
   * DELETE /config/*
   * Delete all documents under the specified path prefix
   */
  fastify.delete('/*', {
    preHandler: [...commonHooks, authzHook('write')],
  }, async (request, reply) => {
    const path = request.configPath;
    const deletedCount = await deleteSubtree(path, getAuthorOptions(request));

    if (deletedCount === 0) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `No configuration found at path: ${path}`,
      });
    }

    return {
      path,
      deletedCount,
      message: 'Configuration deleted successfully',
    };
  });
}
