/*
 * Copyright 2023 Mia s.r.l.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use strict'

const { ObjectId } = require('mongodb')
const { GEOPOINT } = require('./consts')
const { getFieldDefinition } = require('./QueryParser.utils')

const ARRAY_ITEMS_SUFFIX = '.__items'

const NO_GEOPOINT_PATHS = new Set()

// only the GeoJSON Points found at the given paths (see getGeoPointPaths) are converted to their coordinates
function castItem(value, geoPointPaths = NO_GEOPOINT_PATHS, path = '', isArrayItem = false) {
  if (value === null || value === undefined) {
    return value
  }

  // Custom GeoPoint type
  if (typeof value === 'object' && value.type === 'Point' && Array.isArray(value.coordinates)
    && geoPointPaths.has(isArrayItem ? `${path}${ARRAY_ITEMS_SUFFIX}` : path)) {
    return value.coordinates
  }

  if (value instanceof ObjectId) {
    return value.toString()
  }
  if (value instanceof Date) {
    return value.toISOString()
  }

  // NOTE: this works also for arrays
  if (typeof value === 'object') {
    const isArray = Array.isArray(value)
    for (const key of Object.keys(value)) {
      let childPath = path
      if (!isArray) {
        childPath = path ? `${path}.${key}` : key
      }
      value[key] = castItem(value[key], geoPointPaths, childPath, isArray)
    }
  }

  return value
}

const JSON_SCHEMA_COMPOSITIONS = ['anyOf', 'oneOf', 'allOf']

// a JSON schema can be nullable in several ways (a list of types like ["array", "null"], `nullable: true`,
// an anyOf/oneOf/allOf with { type: 'null' }): the schema is visited with all its alternatives,
// following `properties` and `items` regardless of how `type` is written
function getJsonSchemaAlternatives(schema) {
  if (!schema || typeof schema !== 'object') {
    return []
  }
  return [schema, ...JSON_SCHEMA_COMPOSITIONS.flatMap(keyword => [schema[keyword] ?? []].flat())
    .flatMap(getJsonSchemaAlternatives)]
}

function isGeoPointSchema(schema) {
  // eslint-disable-next-line no-underscore-dangle
  return schema?.__mia_configuration?.type === GEOPOINT
}

// getFieldDefinition treats JSON schema arrays whose items are GeoPoint ({ type: 'object', __mia_configuration })
// as arrays of objects and does not handle every nullable schema, so those GeoPoint paths are added here
// without changing how writes are cast
function addJsonSchemaGeoPointPaths(properties = {}, parentPath, geoPointPaths) {
  for (const [key, value] of Object.entries(properties)) {
    const path = parentPath ? `${parentPath}.${key}` : key
    for (const schema of getJsonSchemaAlternatives(value)) {
      if (isGeoPointSchema(schema)) {
        geoPointPaths.add(path)
        continue
      }
      addJsonSchemaGeoPointPaths(schema.properties, path, geoPointPaths)
      for (const items of [schema.items ?? []].flat().flatMap(getJsonSchemaAlternatives)) {
        if (isGeoPointSchema(items)) {
          geoPointPaths.add(`${path}${ARRAY_ITEMS_SUFFIX}`)
        } else {
          addJsonSchemaGeoPointPaths(items.properties, path, geoPointPaths)
        }
      }
    }
  }
}

// returns the paths of the fields declared as GeoPoint in the collection definition,
// using the same notation of getFieldDefinition (array indexes omitted, `.__items` for array items)
function getGeoPointPaths(collectionDefinition) {
  const fieldDefinition = getFieldDefinition(collectionDefinition)
  const geoPointPaths = new Set(Object.keys(fieldDefinition)
    .filter(fieldPath => fieldDefinition[fieldPath] === GEOPOINT))

  if (collectionDefinition.schema) {
    addJsonSchemaGeoPointPaths(collectionDefinition.schema.properties, '', geoPointPaths)
  } else {
    for (const field of collectionDefinition.fields ?? []) {
      const rawObjectSchema = field.type === 'RawObject' ? field.schema : field.items?.schema
      addJsonSchemaGeoPointPaths(rawObjectSchema?.properties, field.name, geoPointPaths)
    }
  }

  return geoPointPaths
}

// a function that return an ObjectId if the input id is in the correct format, a string otherwise.
function castCollectionId(id) {
  return ObjectId.isValid(id) ? new ObjectId(id) : id
}

module.exports = { castItem, castCollectionId, getGeoPointPaths }
