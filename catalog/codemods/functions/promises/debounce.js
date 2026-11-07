// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Debounce user-driven requests and carry an AbortController so a newer
 *   request cancels the in-flight one.
 */

                                      
               
                     
                   
 

                                  
                              
 

function createDebouncer   (
  fn                                                        ,
  options                              ,
)                                                          {
  const opts = { __proto__: null, ...options }                   
  const delayMs = opts.delayMs ?? 900
  let activeController                             
  let activeTimeout                                           
  let counter = 0

  return function schedule(
    requestId                     ,
  )                      {
    const id = requestId ?? String((counter += 1))

    if (activeController !== undefined) {
      activeController.abort()
    }
    if (activeTimeout !== undefined) {
      clearTimeout(activeTimeout)
    }

    const controller = new AbortController()
    activeController = controller

    const promise = new Promise   ((resolve, reject) => {
      activeTimeout = setTimeout(() => {
        activeTimeout = undefined
        if (controller.signal.aborted) {
          reject(new Error('Request aborted'))
          return
        }
        fn(controller.signal, id).then(resolve).catch(reject)
      }, delayMs)
    })

    return {
      abort()       {
        controller.abort()
      },
      promise,
      requestId: id,
    }
  }
}
