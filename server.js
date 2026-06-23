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

function parseSeatLabel(seatLabel) {
    if (typeof seatLabel !== 'string') return null;
    const trimmed = seatLabel.trim().toUpperCase();
    const match = trimmed.match(/^([A-Z]+)(\d+)$/);
    if (match) {
        return {
            fila: match[1],
            numero: parseInt(match[2], 10)
        };
    }
    if (/^\d+$/.test(trimmed)) {
        return { id_asiento: parseInt(trimmed, 10) };
    }
    return null;
}

app.post('/api/comprar', async (req, res) => {
    const { email, id_funcion, metodo_pago, total, asientosSeleccionados, promo_codigo } = req.body;
    const funcionId = Number(id_funcion);

    if (!email || !Number.isInteger(funcionId) || funcionId <= 0 || !metodo_pago || !Array.isArray(asientosSeleccionados) || asientosSeleccionados.length === 0) {
        return res.status(400).json({ error: 'Email, función válida, método de pago y asientos son obligatorios. El cupón es opcional.' });
    }

    const dbPromise = db.promise();
    let transactionStarted = false;

    try {
        const [usuarioResults] = await dbPromise.query('SELECT id_usuario FROM usuarios WHERE email = ?', [email]);
        if (usuarioResults.length === 0) {
            return res.status(400).json({ error: 'El correo electrónico no está registrado.' });
        }

        const id_usuario = usuarioResults[0].id_usuario;
        const [funcionResults] = await dbPromise.query('SELECT id_sala, precio FROM funciones WHERE id_funcion = ?', [funcionId]);
        if (funcionResults.length === 0) {
            console.warn('Compra cancelada: función no existe', { email, funcionId });
            return res.status(400).json({ error: `La función seleccionada no existe (id_funcion=${funcionId}).` });
        }

        const id_sala = funcionResults[0].id_sala;
        const precioFuncion = parseFloat(funcionResults[0].precio) || 0;
        const totalCalculado = precioFuncion * asientosSeleccionados.length;

        await dbPromise.beginTransaction();
        transactionStarted = true;

        const reservaSql = 'INSERT INTO reservas (id_usuario, id_funcion, total_pago, fecha_reserva) VALUES (?, ?, ?, NOW())';
        const [reservaResult] = await dbPromise.query(reservaSql, [id_usuario, funcionId, totalCalculado]);
        const id_reserva = reservaResult.insertId;

        for (const seatItem of asientosSeleccionados) {
            const seat = parseSeatLabel(seatItem);
            if (!seat) {
                throw { status: 400, message: `Formato de asiento inválido: ${seatItem}` };
            }

            const findSeatSql = seat.id_asiento
                ? 'SELECT id_asiento FROM asientos WHERE id_asiento = ? AND id_sala = ?'
                : 'SELECT id_asiento FROM asientos WHERE fila = ? AND numero = ? AND id_sala = ?';
            const findSeatParams = seat.id_asiento ? [seat.id_asiento, id_sala] : [seat.fila, seat.numero, id_sala];
            const [seatResults] = await dbPromise.query(findSeatSql, findSeatParams);

            let id_asiento;
            if (seatResults.length > 0) {
                id_asiento = seatResults[0].id_asiento;
            } else {
                if (seat.id_asiento) {
                    throw { status: 400, message: `El asiento con ID ${seat.id_asiento} no existe en esta sala.` };
                }
                const [insertSeatResult] = await dbPromise.query('INSERT INTO asientos (id_sala, fila, numero) VALUES (?, ?, ?)', [id_sala, seat.fila, seat.numero]);
                id_asiento = insertSeatResult.insertId;
            }

            const reservedSql = `SELECT COUNT(*) AS cantidad FROM detalle_reservas dr
                JOIN reservas r ON dr.id_reserva = r.id_reserva
                WHERE r.id_funcion = ? AND dr.id_asiento = ?`;
            const [reservedResults] = await dbPromise.query(reservedSql, [funcionId, id_asiento]);
            if (reservedResults[0].cantidad > 0) {
                throw { status: 400, message: `El asiento ${seatItem} ya está reservado para esta función.` };
            }

            const insertDetalleSql = 'INSERT INTO detalle_reservas (id_reserva, id_asiento) VALUES (?, ?)';
            await dbPromise.query(insertDetalleSql, [id_reserva, id_asiento]);
        }

        await dbPromise.commit();
        transactionStarted = false;

        const [fechaRows] = await dbPromise.query('SELECT fecha_reserva FROM reservas WHERE id_reserva = ?', [id_reserva]);
        const reservaFecha = fechaRows.length > 0 ? fechaRows[0].fecha_reserva : null;

        res.status(201).json({
            message: 'Compra completada con éxito.',
            id_reserva,
            total: totalCalculado,
            fecha_reserva: reservaFecha,
            asientos: asientosSeleccionados
        });
    } catch (error) {
        if (transactionStarted) {
            await dbPromise.rollback();
        }

        if (error && error.status) {
            return res.status(error.status).json({ error: error.message });
        }

        console.error('Error en /api/comprar:', error);
        return res.status(500).json({ error: 'Error al procesar la compra.' });
    }
});

app.get('/api/funcion/:id_funcion', (req, res) => {
    const { id_funcion } = req.params;
    if (!id_funcion) {
        return res.status(400).json({ error: 'El parámetro id_funcion es requerido.' });
    }

    const sql = `SELECT f.id_funcion, f.fecha, f.hora, f.precio,
        p.titulo AS pelicula_titulo,
        s.nombre AS sala_nombre,
        c.nombre AS cine_nombre
        FROM funciones f
        JOIN peliculas p ON f.id_pelicula = p.id_pelicula
        JOIN salas s ON f.id_sala = s.id_sala
        JOIN cines c ON s.id_cine = c.id_cine
        WHERE f.id_funcion = ?`;

    db.query(sql, [id_funcion], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Error al obtener la información de la función.' });
        }

        if (results.length === 0) {
            return res.status(404).json({ error: 'Función no encontrada.' });
        }

        const fila = results[0];
        res.status(200).json({
            id_funcion: fila.id_funcion,
            fecha: fila.fecha,
            hora: fila.hora,
            precio: fila.precio,
            pelicula: fila.pelicula_titulo,
            sala: fila.sala_nombre,
            cine: fila.cine_nombre
        });
    });
});

app.get('/api/asientos-ocupados/:id_funcion', (req, res) => {
    const { id_funcion } = req.params;

    if (!id_funcion) {
        return res.status(400).json({ error: 'El parámetro id_funcion es requerido.' });
    }

    const sql = `SELECT a.fila, a.numero
        FROM detalle_reservas dr
        JOIN reservas r ON dr.id_reserva = r.id_reserva
        JOIN asientos a ON dr.id_asiento = a.id_asiento
        WHERE r.id_funcion = ?`;

    db.query(sql, [id_funcion], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Error al obtener los asientos ocupados.' });
        }

        const ocupados = results.map((row) => ({ fila: row.fila, numero: row.numero }));
        res.status(200).json({ ocupados });
    });
});

app.get('/api/mis-reservas', (req, res) => {
    const { email } = req.query;

    if (!email) {
        return res.status(400).json({ error: 'El parámetro email es requerido.' });
    }

    const sql = `SELECT
            r.id_reserva,
            r.total_pago,
            r.fecha_reserva,
            f.id_funcion,
            f.fecha AS funcion_fecha,
            f.hora AS funcion_hora,
            f.precio AS precio_funcion,
            p.id_pelicula,
            p.titulo AS pelicula_titulo,
            p.genero AS pelicula_genero,
            s.id_sala,
            s.nombre AS sala_nombre,
            c.id_cine,
            c.nombre AS cine_nombre,
            c.direccion AS cine_direccion,
            GROUP_CONCAT(CONCAT(a.fila, a.numero) ORDER BY a.fila, a.numero SEPARATOR ', ') AS asientos
        FROM reservas r
        JOIN usuarios u ON r.id_usuario = u.id_usuario
        JOIN funciones f ON r.id_funcion = f.id_funcion
        JOIN peliculas p ON f.id_pelicula = p.id_pelicula
        JOIN salas s ON f.id_sala = s.id_sala
        JOIN cines c ON s.id_cine = c.id_cine
        LEFT JOIN detalle_reservas dr ON r.id_reserva = dr.id_reserva
        LEFT JOIN asientos a ON dr.id_asiento = a.id_asiento
        WHERE u.email = ?
        GROUP BY r.id_reserva, f.id_funcion, p.id_pelicula, s.id_sala, c.id_cine
        ORDER BY r.fecha_reserva DESC`;

    db.query(sql, [email], (err, results) => {
        if (err) {
            console.error("Error al obtener reservas:", err);
            return res.status(500).json({ error: 'Error al obtener las reservas del usuario.' });
        }

        const reservas = results.map((row) => ({
            id_reserva: row.id_reserva,
            total_pago: row.total_pago,
            fecha_reserva: row.fecha_reserva,
            funcion: {
                id_funcion: row.id_funcion,
                fecha: row.funcion_fecha,
                hora: row.funcion_hora,
                precio: row.precio_funcion
            },
            pelicula: {
                id_pelicula: row.id_pelicula,
                titulo: row.pelicula_titulo,
                genero: row.pelicula_genero,
                duracion: row.pelicula_duracion
            },
            sala: {
                id_sala: row.id_sala,
                nombre: row.sala_nombre,
                capacidad: row.sala_capacidad
            },
            cine: {
                id_cine: row.id_cine,
                nombre: row.cine_nombre,
                direccion: row.cine_direccion
            },
            asientos: row.asientos ? row.asientos.split(', ') : []
        }));

        res.status(200).json({ reservas });
    });
});

app.get('/api/promociones-usuario', (req, res) => {
    const { email } = req.query;

    if (!email) {
        return res.status(400).json({ error: 'El parámetro email es requerido.' });
    }

    const sql = `SELECT pr.id_promocion, pr.nombre, pr.descripcion, pr.descuento
        FROM usuarios_promociones up
        JOIN usuarios u ON up.id_usuario = u.id_usuario
        JOIN promociones pr ON up.id_promocion = pr.id_promocion
        WHERE u.email = ?`;

    db.query(sql, [email], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Error al obtener las promociones del usuario.' });
        }

        res.status(200).json({ promociones: results });
    });
});

// 3. Levantar el Servidor en el Puerto 3000
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Servidor backend corriendo en http://localhost:${PORT}`);
});