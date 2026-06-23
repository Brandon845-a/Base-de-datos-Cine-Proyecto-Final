const express = require('express');
const mysql = require('mysql2');
const bcrypt = require('bcryptjs');
const cors = require('cors');

const app = express();

app.use(cors());
app.use(express.json());

// Conexión a MariaDB
const db = mysql.createConnection({
    host: 'localhost',
    user: 'root',                  
    password: 'password', // Asegúrate de que sea tu contraseña real de MariaDB
    database: 'proyecto_final_db' // Asegúrate de que se llame así en DBeaver
});

// Conectar a la base de datos
db.connect((err) => {
    if (err) {
        console.error('Error crítico al conectar a MariaDB:', err);
        return;
    }
    console.log('¡Conectado exitosamente a la base de datos MariaDB!');
});

// 1. RUTA: Registrar Usuarios (POST)
app.post('/api/registro', async (req, res) => {
    const { nombre, email, password } = req.body;

    if (!nombre || !email || !password) {
        return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
    }

    try {
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const sql = `INSERT INTO usuarios (nombre, email, password) VALUES (?, ?, ?)`;
        
        db.query(sql, [nombre, email, hashedPassword], (err, result) => {
            if (err) {
                if (err.code === 'ER_DUP_ENTRY') {
                    return res.status(400).json({ error: 'El correo electrónico ya está registrado.' });
                }
                return res.status(500).json({ error: 'Error al guardar en la base de datos.' });
            }
            res.status(201).json({ message: 'Usuario registrado con éxito' });
        });
    } catch (e) {
        res.status(500).json({ error: 'Error interno del servidor.' });
    }
});

// 2. RUTA AGREGADA: Iniciar Sesión / Login (POST)
app.post('/api/login', (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
    }

    // Buscamos el usuario por su correo
    const sql = `SELECT * FROM usuarios WHERE email = ?`;
    db.query(sql, [email], async (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Error en la base de datos.' });
        }
        
        // Si no se encuentra el correo registrado
        if (results.length === 0) {
            return res.status(400).json({ error: 'El correo electrónico no está registrado.' });
        }

        const usuario = results[0];

        // Comparamos la clave escrita con la clave encriptada de la BD
        const coincide = await bcrypt.compare(password, usuario.password);
        if (!coincide) {
            return res.status(400).json({ error: 'La contraseña es incorrecta.' });
        }

        // Si todo coincide, mandamos el nombre del usuario al frontend
        res.status(200).json({ 
            message: 'Inicio de sesión exitoso',
            nombreUsuario: usuario.nombre 
        });
    });
});

// 3. Levantar el Servidor en el Puerto 3000
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Servidor backend corriendo en http://localhost:${PORT}`);
});