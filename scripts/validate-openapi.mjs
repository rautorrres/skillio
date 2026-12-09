import SwaggerParser from '@apidevtools/swagger-parser';
const api = await SwaggerParser.validate('docs/openapi.yaml');
console.log(`OpenAPI ${api.openapi} válido · ${Object.keys(api.paths).length} rutas`);
