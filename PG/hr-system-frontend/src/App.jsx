import React from 'react'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import Login from './Components/Login/Login'
import HRDashboard from './Components/HRDashboard/HRDashboard'
import EmployeeDashboard from './Components/EmployeeDashboard/EmployeeDashboard'

const App = () => {

  const router = createBrowserRouter([
    {path:'/Login' , element:<Login/>},
    {index:true , element:<Login/>},
    {path:'/HRDashboard' , element:<HRDashboard/>},
    {path:'/EmployeeDashboard' , element:<EmployeeDashboard/>}
  ])

  return (
    <>
      <RouterProvider router={router}/>
    </>
  )
}

export default App
