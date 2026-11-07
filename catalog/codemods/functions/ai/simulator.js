// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Node/browser-agnostic simulator of the stable `LanguageModel` Prompt
 *   API. Useful for CI, node-smol SEA builds, and any environment where
 *   Chrome's on-device model is unavailable. The simulator conforms to the same
 *   shape as the browser global so `createBuiltinModel` works unchanged.
 */

/**
 * One message in a prompt exchange.
 */
                          
                                                
                          
 

/**
 * The session-like shape the Prompt API exposes.
 */
                              
                                              
                                                             
 

/**
 * The factory-like shape the Prompt API exposes.
 */
                                    
                                 
                                                            
 

                               
                           
                                          
 

                                                
     
                                                                             
                                                      
     
                                                 

     
                                                                              
                             
     
                                             
     
                                        
     
                                        
 

class LanguageModelSimulator                              {
           #fallback        
           #rules                

  constructor(options                                            ) {
    const opts = {
      __proto__: null,
      ...options,
    }                                 
    this.#fallback = opts.fallback ?? '{"summary":"no matching rule"}'
    this.#rules = opts.rules ?? []
  }

  availability()                       {
    return Promise.resolve('available')
  }

  async create(_options                     )                       {
    return new LanguageModelSessionSimulator(this.#rules, this.#fallback)
  }
}

class LanguageModelSessionSimulator                        {
           #fallback        
           #rules                

  constructor(rules                , fallback        ) {
    this.#rules = rules
    this.#fallback = fallback
  }

  async prompt(messages           )                  {
    return this.#resolve(messages)
  }

  promptStreaming(messages           )                        {
    const response = this.#resolve(messages)
    return (async function* generate()                         {
      yield response
    })()
  }

  #resolve(messages           )         {
    const text = messages.map(m => m.content).join('\n')
    for (const rule of this.#rules) {
      if (rule.when(text)) {
        return rule.response
      }
    }
    return this.#fallback
  }
}

/**
 * Install the simulator onto `globalThis.LanguageModel` so
 * `createBuiltinModel` finds it.
 */
function installLanguageModelSimulator(
  options                                            ,
)                         {
  const { target = globalThis } = {
    __proto__: null,
    ...options,
  }                                 
  const simulator = new LanguageModelSimulator(options)
  ;(target                                                     ).LanguageModel =
    simulator
  return simulator
}
