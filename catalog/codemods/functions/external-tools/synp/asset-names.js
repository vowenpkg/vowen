// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Upstream synp package coordinates. npm package only — no per-platform
 *   binaries — so the asset surface is just the package spec.
 */

                                     
     
                                           
     
                 
 

/**
 * Build the npm package spec string for the requested synp version.
 */
function getSynpPackageSpec(options                    )         {
  options = { __proto__: null, ...options }                  
  return `synp@${options.version}`
}
